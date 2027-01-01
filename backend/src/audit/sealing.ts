import { desc, sql } from "drizzle-orm";
import type { Transaction } from "../auth/revocation";
import type { Database } from "../db";
import { auditEvents, auditSeals } from "../db/schema";
import { LOCKS } from "../lib/locks";
import type { Archive, ArchivedFile } from "./archive";
import { linesOfTransactions } from "./events";
import {
	hasValidSignature,
	makeSeal,
	NO_PREVIOUS_HASH,
	type PublicKeys,
	parseSealedFile,
	type Seal,
	type SealHeader,
	type Signer,
	sealContent,
	sealedFile,
	sealHash,
	sealName,
} from "./seal";

/** Larger batches happen only when one transaction wrote more events than this. */
const EVENTS_PER_SEAL = 10_000;

export interface SealerDeps {
	db: Database;
	archive: Archive;
	signer: Signer;
	/** Must know the signer's own key, and those before it. */
	keys: PublicKeys;
	eventsPerSeal?: number;
}

interface Start {
	number: number;
	fromXid: bigint;
	previousHash: string;
}

async function nextStart(tx: Transaction): Promise<Start> {
	const [last] = await tx.select().from(auditSeals).orderBy(desc(auditSeals.number)).limit(1);

	return last
		? { number: last.number + 1, fromXid: last.toXid, previousHash: last.hash }
		: { number: 1, fromXid: 0n, previousHash: NO_PREVIOUS_HASH };
}

/** Every transaction below this number has ended, so none can still add events. */
async function finishedBelow(tx: Transaction): Promise<bigint> {
	const { rows } = await tx.execute<{ xmin: string }>(
		sql`select pg_snapshot_xmin(pg_current_snapshot())::text as xmin`,
	);

	return BigInt(rows[0]?.xmin ?? 0);
}

/** Null when nothing is waiting. A cut never falls inside a transaction. */
async function rangeEnd(tx: Transaction, from: bigint, limit: number): Promise<bigint | null> {
	const end = await finishedBelow(tx);

	if (end < from) {
		throw new Error(
			`Transaction numbers went back from ${from} to ${end}. Was the database restored from a dump?`,
		);
	}

	const waiting = sql`${auditEvents.xid} >= ${from} and ${auditEvents.xid} < ${end}`;
	const at = async (offset: number) => {
		const [row] = await tx
			.select({ xid: auditEvents.xid })
			.from(auditEvents)
			.where(waiting)
			.orderBy(auditEvents.xid)
			.limit(1)
			.offset(offset);

		return row?.xid;
	};
	const first = await at(0);

	if (first === undefined) return null;

	const cut = await at(limit);

	if (cut === undefined) return end;

	return cut > first ? cut : first + 1n;
}

async function insertSeal(tx: Transaction, header: SealHeader, seal: Seal): Promise<void> {
	await tx.insert(auditSeals).values({
		...seal,
		number: header.number,
		fromXid: BigInt(header.fromXid),
		toXid: BigInt(header.toXid),
		eventCount: header.eventCount,
		previousHash: header.previousHash,
		objectKey: sealName(header.number),
	});
}

/**
 * A file without a row is left by a crash between the two. It cannot be deleted or
 * replaced, so its row is written now, provided that it still says what the database says.
 */
async function adopt(
	tx: Transaction,
	{ keys }: SealerDeps,
	start: Start,
	file: ArchivedFile,
): Promise<void> {
	const found = parseSealedFile(file.text);
	const problem = (what: string) =>
		new Error(`The archive holds seal ${start.number}, which the database lacks: ${what}`);

	if (!found) throw problem("it cannot be read");
	if (!file.locked) throw problem("it can be deleted");

	const { header, content, seal } = found;

	if (seal.hash !== sealHash(start.previousHash, content) || !hasValidSignature(keys, seal)) {
		throw problem("its hash or signature is wrong");
	}

	const [fromXid, toXid] = [BigInt(header.fromXid), BigInt(header.toXid)];
	const lines = await linesOfTransactions(tx, fromXid, toXid);
	const expected: SealHeader = {
		number: start.number,
		fromXid: String(start.fromXid),
		toXid: header.toXid,
		eventCount: lines.length,
		previousHash: start.previousHash,
	};

	if (content !== sealContent(expected, lines)) throw problem("the events differ");

	await insertSeal(tx, header, seal);
}

/**
 * Seals the next batch. Undefined when nothing is waiting or another sealer is at work.
 * The lock ends with the transaction, so a sealer that dies never leaves it behind.
 */
export async function sealNext(deps: SealerDeps): Promise<{ number: number } | undefined> {
	const { db, archive, signer, eventsPerSeal = EVENTS_PER_SEAL } = deps;

	return db.transaction(async (tx) => {
		const { rows } = await tx.execute<{ mine: boolean }>(
			sql`select pg_try_advisory_xact_lock(${LOCKS.seal}) as mine`,
		);

		if (!rows[0]?.mine) return undefined;

		const start = await nextStart(tx);
		const name = sealName(start.number);
		const left = await archive.get(name);

		if (left) {
			await adopt(tx, deps, start, left);

			return { number: start.number };
		}

		const toXid = await rangeEnd(tx, start.fromXid, eventsPerSeal);

		if (toXid === null) return undefined;

		const lines = await linesOfTransactions(tx, start.fromXid, toXid);
		const header: SealHeader = {
			number: start.number,
			fromXid: String(start.fromXid),
			toXid: String(toXid),
			eventCount: lines.length,
			previousHash: start.previousHash,
		};
		const content = sealContent(header, lines);
		const seal = await makeSeal(signer, start.previousHash, content);

		// Another sealer that lost its lock was faster. The next round takes over its file.
		if (!(await archive.put(name, sealedFile(content, seal)))) return undefined;

		await insertSeal(tx, header, seal);

		return { number: start.number };
	});
}

/** Seconds since the oldest event that no seal covers. 0 when there is none. */
export async function unsealedSeconds(db: Database): Promise<number> {
	const { rows } = await db.execute<{ seconds: number | null }>(sql`
		select extract(epoch from clock_timestamp() - min(at))::float8 as seconds
		from (
			select at from audit_events
			where xid >= coalesce((select max(to_xid) from audit_seals), 0)
			order by xid limit 1000
		) waiting
	`);

	return rows[0]?.seconds ?? 0;
}
