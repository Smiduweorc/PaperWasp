import { generateKeyPairSync } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { Database } from "../../db";
import { auditEvents, auditSeals } from "../../db/schema";
import { writeAudit } from "../../services/audit.service";
import { createTestDatabase } from "../../test/db";
import { localSigner, readPublicKeys, type Signer } from "../seal";
import { sealNext, unsealedSeconds } from "../sealing";
import { verifyFiles, verifySeals } from "../verify";
import { MemoryArchive } from "./memoryArchive";

const newSigner = () =>
	localSigner(
		generateKeyPairSync("ed25519")
			.privateKey.export({ type: "pkcs8", format: "pem" })
			.toString(),
	);

let db: Database;
let archive: MemoryArchive;
let signer: Signer & { publicKey: string };

beforeEach(async () => {
	db = await createTestDatabase();
	archive = new MemoryArchive();
	signer = newSigner();
});

const deps = (extra: object = {}) => ({
	db,
	archive,
	signer,
	keys: readPublicKeys([signer.publicKey]),
	...extra,
});
const record = (action: string, tx: Pick<Database, "insert"> = db) =>
	writeAudit(tx as Database, { actor: null, requestId: "test" }, { action, detail: { n: 1 } });
const verifyAll = () => verifySeals(deps(), { from: 1, to: 100 });

/** Three seals of one event each. */
async function threeSeals() {
	for (const action of ["one", "two", "three"]) {
		await record(action);
		await sealNext(deps());
	}
}

/** What a database administrator could do. */
async function withoutTrigger(change: () => Promise<unknown>) {
	await db.execute(sql`alter table audit_events disable trigger audit_events_insert_only`);
	await change();
	await db.execute(sql`alter table audit_events enable trigger audit_events_insert_only`);
}

describe("sealing", () => {
	it("chains batches and leaves none out", async () => {
		await threeSeals();
		expect(await sealNext(deps())).toBeUndefined();

		const seals = await db.select().from(auditSeals).orderBy(auditSeals.number);
		expect(seals.map((seal) => [seal.number, seal.eventCount])).toEqual([
			[1, 1],
			[2, 1],
			[3, 1],
		]);
		expect(seals[0]?.previousHash).toBe("0".repeat(64));
		expect(seals[2]?.previousHash).toBe(seals[1]?.hash);
		expect(seals[2]?.fromXid).toBe(seals[1]?.toXid);
		expect(await verifyAll()).toEqual({ ok: true, checked: 3, lastNumber: 3 });
	});

	it("cuts a backlog between transactions, never inside one", async () => {
		await db.transaction(async (tx) => {
			for (const action of ["a", "b", "c"]) await record(action, tx);
		});
		await record("d");
		await record("e");
		await record("f");
		while (await sealNext(deps({ eventsPerSeal: 2 })));

		const seals = await db.select().from(auditSeals).orderBy(auditSeals.number);
		expect(seals.map((seal) => seal.eventCount)).toEqual([3, 2, 1]);
		expect(await verifyAll()).toMatchObject({ ok: true, checked: 3 });
	});

	it("takes over a file whose row was lost in a crash, and goes on", async () => {
		await record("one");
		const { put } = archive;
		archive.put = async (name, text) => {
			await put.call(archive, name, text);
			throw new Error("connection lost");
		};
		await expect(sealNext(deps())).rejects.toThrow("connection lost");
		expect(await db.select().from(auditSeals)).toEqual([]);

		archive.put = put;
		await record("two");
		await sealNext(deps());
		await sealNext(deps());

		const seals = await db.select().from(auditSeals).orderBy(auditSeals.number);
		expect(seals.map((seal) => seal.eventCount)).toEqual([1, 1]);
		expect(archive.files.size).toBe(2);
		expect(await verifyAll()).toMatchObject({ ok: true, checked: 2 });
	});

	it("does not take over a file that says something else, or can be deleted", async () => {
		await threeSeals();
		await db.delete(auditSeals).where(eq(auditSeals.number, 3));
		const file = archive.files.get("000000000003.jsonl");
		if (!file) throw new Error("No third file");

		archive.files.set("000000000003.jsonl", { ...file, locked: false });
		await expect(sealNext(deps())).rejects.toThrow("it can be deleted");
		archive.files.set("000000000003.jsonl", file);
		await withoutTrigger(() => db.delete(auditEvents).where(eq(auditEvents.action, "three")));
		await expect(sealNext(deps())).rejects.toThrow("the events differ");
	});

	it("stops when transaction numbers went back", async () => {
		await threeSeals();
		await db.update(auditSeals).set({ toXid: 9_000_000_000n }).where(eq(auditSeals.number, 3));

		await expect(sealNext(deps())).rejects.toThrow("Transaction numbers went back");
	});

	it("tells how long the oldest event has waited", async () => {
		expect(await unsealedSeconds(db)).toBe(0);
		await db.insert(auditEvents).values({
			requestId: "test",
			action: "old",
			result: "allowed",
			detail: {},
			at: new Date(Date.now() - 1_000_000),
		});
		expect(Math.round((await unsealedSeconds(db)) / 100)).toBe(10);
		await sealNext(deps());
		expect(await unsealedSeconds(db)).toBe(0);
	});
});

describe("verification names the first seal that does not match", () => {
	beforeEach(threeSeals);

	it.each([
		[
			"changed",
			() =>
				db
					.update(auditEvents)
					.set({ detail: { n: 2 } })
					.where(eq(auditEvents.action, "two")),
		],
		[
			"changed by a microsecond",
			() =>
				db.execute(
					sql`update audit_events set at = at + interval '1 microsecond' where action = 'two'`,
				),
		],
		[
			"given an actor",
			() =>
				db.execute(
					sql`update audit_events set actor_id = gen_random_uuid() where action = 'two'`,
				),
		],
		["deleted", () => db.delete(auditEvents).where(eq(auditEvents.action, "two"))],
		[
			"added later",
			() =>
				db.execute(
					sql`insert into audit_events (request_id, action, result, detail, xid) select 'x', 'forged', 'allowed', '{}', xid from audit_events where action = 'two'`,
				),
		],
	])("an event was %s", async (_name, change) => {
		await withoutTrigger(change as () => Promise<unknown>);

		expect(await verifyAll()).toEqual({
			ok: false,
			checked: 1,
			number: 2,
			problem: "The events in the database are not the ones that were sealed.",
		});
	});

	it("a seal was deleted", async () => {
		await db.delete(auditSeals).where(eq(auditSeals.number, 2));

		expect(await verifyAll()).toMatchObject({ ok: false, number: 2, checked: 1 });
		expect(await verifySeals(deps(), { from: 3, to: 3 })).toMatchObject({ number: 2 });
	});

	it("the last seals were deleted", async () => {
		await db.delete(auditSeals).where(eq(auditSeals.number, 3));
		expect(await verifyAll()).toMatchObject({ ok: false, number: 3, checked: 2 });

		await db.delete(auditSeals);
		expect(await verifyAll()).toMatchObject({ ok: false, number: 1, checked: 0 });
	});

	it("the archive was edited or lost a file", async () => {
		const name = "000000000002.jsonl";
		const file = archive.files.get(name);
		if (!file) throw new Error("No second file");

		archive.files.set(name, { ...file, text: file.text.replace('"two"', '"2wo"') });
		expect(await verifyAll()).toMatchObject({
			number: 2,
			problem: "Its file in the archive is different.",
		});
		archive.files.delete(name);
		expect(await verifyAll()).toMatchObject({
			number: 2,
			problem: "Its file is missing from the archive.",
		});
	});

	it("the seal was made again with another key", async () => {
		const forger = newSigner();
		await db.delete(auditSeals);
		archive.files.clear();
		await sealNext(deps({ signer: forger }));

		expect(await verifyAll()).toMatchObject({
			number: 1,
			problem: "The signature is wrong, or its key is unknown.",
		});
	});
});

describe("the archive checked alone", () => {
	beforeEach(threeSeals);

	async function* stored() {
		for (const [name, { text }] of [...archive.files].sort()) yield { name, text };
	}
	const check = () => verifyFiles(stored(), readPublicKeys([signer.publicKey]));

	it("passes, also when the oldest files have expired", async () => {
		expect(await check()).toEqual({ ok: true, checked: 3, lastNumber: 3 });
		archive.files.delete("000000000001.jsonl");
		expect(await check()).toEqual({ ok: true, checked: 2, lastNumber: 3 });
	});

	it("finds a missing, an edited and a foreign file", async () => {
		const name = "000000000002.jsonl";
		const file = archive.files.get(name);
		const third = archive.files.get("000000000003.jsonl");
		if (!file || !third) throw new Error("Files are missing");

		archive.files.delete(name);
		expect(await check()).toMatchObject({ ok: false, number: 2 });
		archive.files.set(name, { ...file, text: file.text.replace('"n":1', '"n":2') });
		expect(await check()).toMatchObject({ ok: false, number: 2 });
		archive.files.set(name, third);
		expect(await check()).toMatchObject({ ok: false, number: 2 });
	});
});
