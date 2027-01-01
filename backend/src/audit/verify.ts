import { and, asc, eq, gte, lte } from "drizzle-orm";
import type { Transaction } from "../auth/revocation";
import { auditSeals } from "../db/schema";
import type { Archive } from "./archive";
import { linesOfTransactions } from "./events";
import {
	hasValidSignature,
	NO_PREVIOUS_HASH,
	type PublicKeys,
	parseSealedFile,
	sealContent,
	sealedFile,
	sealHash,
	sealName,
} from "./seal";

type SealRow = typeof auditSeals.$inferSelect;
type Reader = Pick<Transaction, "select">;

const SEALS_PER_QUERY = 100;
/** A file this young may belong to a seal whose row is being written. */
const IN_PROGRESS_MS = 60_000;

export type Verification = { checked: number } & (
	| { ok: true; lastNumber: number }
	| { ok: false; number: number; problem: string }
);

/** Where the chain has to continue. */
interface Link {
	number: number;
	hash: string;
	/** Undefined when the batch before it is not at hand. */
	toXid: string | undefined;
}

const FIRST: Link = { number: 0, hash: NO_PREVIOUS_HASH, toXid: "0" };

/** For a seal whose events were kept long enough: only the archive still has them. */
function archivedProblem(text: string, keys: PublicKeys, row: SealRow): string | undefined {
	const found = parseSealedFile(text);

	if (!found || found.seal.hash !== row.hash) return "Its file in the archive is different.";
	if (sealHash(row.previousHash, found.content) !== row.hash) {
		return "The content of its file does not match its hash.";
	}
	if (!hasValidSignature(keys, row)) return "The signature is wrong, or its key is unknown.";

	return undefined;
}

async function problemOf(
	tx: Reader,
	archive: Archive,
	keys: PublicKeys,
	previous: Link,
	row: SealRow,
): Promise<string | undefined> {
	if (row.previousHash !== previous.hash) return "It does not follow the seal before it.";
	if (String(row.fromXid) !== previous.toXid) return "It leaves out or repeats transactions.";

	const file = await archive.get(sealName(row.number));

	if (!file) return "Its file is missing from the archive.";
	if (row.eventsDeletedAt) return archivedProblem(file.text, keys, row);

	const lines = await linesOfTransactions(tx, row.fromXid, row.toXid);
	const content = sealContent(
		{
			number: row.number,
			fromXid: String(row.fromXid),
			toXid: String(row.toXid),
			eventCount: row.eventCount,
			previousHash: row.previousHash,
		},
		lines,
	);

	if (lines.length !== row.eventCount || sealHash(row.previousHash, content) !== row.hash) {
		return "The events in the database are not the ones that were sealed.";
	}
	if (!hasValidSignature(keys, row)) return "The signature is wrong, or its key is unknown.";

	if (file.text !== sealedFile(content, row)) return "Its file in the archive is different.";

	return undefined;
}

/**
 * Recomputes the seals `from` to `to` (included) from the events, and compares them with
 * the signatures and the archive. Stops at the first that does not match.
 */
export async function verifySeals(
	{ db, archive, keys }: { db: Reader; archive: Archive; keys: PublicKeys },
	{ from, to }: { from: number; to: number },
): Promise<Verification> {
	let previous = FIRST;

	if (from > 1) {
		const [before] = await db
			.select()
			.from(auditSeals)
			.where(eq(auditSeals.number, from - 1));

		if (!before) {
			return { ok: false, checked: 0, number: from - 1, problem: "The seal is missing." };
		}

		previous = { number: before.number, hash: before.hash, toXid: String(before.toXid) };
	}

	let checked = 0;

	while (previous.number < to) {
		const rows = await db
			.select()
			.from(auditSeals)
			.where(and(gte(auditSeals.number, previous.number + 1), lte(auditSeals.number, to)))
			.orderBy(asc(auditSeals.number))
			.limit(SEALS_PER_QUERY);

		for (const row of rows) {
			const number = previous.number + 1;
			const problem =
				row.number === number
					? await problemOf(db, archive, keys, previous, row)
					: "The seal is missing.";

			if (problem) return { ok: false, checked, number, problem };

			previous = { number, hash: row.hash, toXid: String(row.toXid) };
			checked++;
		}

		if (rows.length < SEALS_PER_QUERY) break;
	}

	// The end of the chain can be cut off without breaking it. The archive still knows.
	if (previous.number < to) {
		const number = previous.number + 1;
		const file = await archive.get(sealName(number));

		if (file && Date.now() - file.storedAt.getTime() > IN_PROGRESS_MS) {
			const problem = "The seal is in the archive but missing from the database.";

			return { ok: false, checked, number, problem };
		}
	}

	return { ok: true, checked, lastNumber: previous.number };
}

/** Checks files alone, in order. The first may be any number: older ones may have expired. */
export async function verifyFiles(
	files: AsyncIterable<{ name: string; text: string }>,
	keys: PublicKeys,
): Promise<Verification> {
	let previous: Link | undefined;
	let checked = 0;

	for await (const { name, text } of files) {
		const number: number = previous ? previous.number + 1 : Number.parseInt(name, 10);
		const fail = (problem: string): Verification => ({ ok: false, checked, number, problem });

		if (name !== sealName(number)) return fail("The file is missing.");

		const found = parseSealedFile(text);

		if (!found) return fail("The file cannot be read.");

		const { header, content, seal } = found;
		const link = previous ?? (number === 1 ? FIRST : undefined);

		if (header.number !== number) return fail("The file holds another seal.");
		if (sealHash(header.previousHash, content) !== seal.hash) {
			return fail("The content does not match its hash.");
		}
		if (!hasValidSignature(keys, seal)) {
			return fail("The signature is wrong, or its key is unknown.");
		}
		if (link && (header.previousHash !== link.hash || header.fromXid !== link.toXid)) {
			return fail("It does not follow the seal before it.");
		}

		previous = { number, hash: seal.hash, toXid: header.toXid };
		checked++;
	}

	return { ok: true, checked, lastNumber: previous?.number ?? 0 };
}
