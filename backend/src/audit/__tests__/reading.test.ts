import { generateKeyPairSync } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { loadAccess } from "../../auth/access";
import { auditEvents } from "../../db/schema";
import { logger } from "../../lib/logger";
import { exportAudit, verifyAudit } from "../../services/audit.service";
import type { ServiceCtx } from "../../services/context";
import { type Browser, World } from "../../test/world";
import { localSigner, readPublicKeys } from "../seal";
import { sealNext } from "../sealing";
import { MemoryArchive } from "./memoryArchive";

let world: World;
let ownerId: string;
let owner: Browser;
let hr: string;
let it_: string;

beforeEach(async () => {
	world = await World.create();
	ownerId = await world.person("owner@example.com", "Owner");
	owner = (await world.signInFully("owner@example.com")).browser;
	hr = (await owner.ok("departments.create", { name: "HR" })).id;
	it_ = (await owner.ok("departments.create", { name: "IT" })).id;
});

async function ctxOf(userId: string): Promise<ServiceCtx> {
	const now = new Date();

	return {
		db: world.db,
		log: logger,
		mailer: { send: async () => {} },
		actor: {
			id: userId,
			email: "",
			sessionId: crypto.randomUUID(),
			access: await loadAccess(world.db, userId),
			emailCodeAt: now,
			authenticatorAt: now,
		},
		requestId: "test",
		surface: "all",
		userAgent: null,
	};
}

const at = (time: string, action: string, extra: object = {}) =>
	world.db.insert(auditEvents).values({
		at: new Date(`2026-03-01T${time}Z`),
		requestId: "old",
		action,
		result: "allowed",
		detail: {},
		...extra,
	});

describe("listing", () => {
	it("filters by time, result and person", async () => {
		await at("10:00:00", "first", { actorId: ownerId });
		await at("11:00:00", "second", { result: "refused" });
		await at("12:00:00", "third");
		const names = async (input: object) =>
			(await owner.get("audit.list", { to: "2026-03-01T12:00:00Z", ...input })).data.map(
				(event: { action: string }) => event.action,
			);

		expect(await names({})).toEqual(["second", "first"]);
		expect(await names({ from: "2026-03-01T10:30:00Z" })).toEqual(["second"]);
		expect(await names({ result: "refused" })).toEqual(["second"]);
		expect(await names({ actorId: ownerId })).toEqual(["first"]);
		expect((await owner.get("audit.list", { from: "yesterday" })).status).toBe(400);
	});

	it("shows a department's auditor that department only", async () => {
		const userId = await world.person("mia@example.com");
		await owner.ok("departments.setMember", { departmentId: hr, userId, member: true });
		await owner.ok("departments.setOverride", {
			departmentId: hr,
			target: { userId },
			allow: ["audit.view_department"],
			deny: [],
		});
		const mia = await world.signIn("mia@example.com");
		const list = (input: object) => mia.get("audit.list", input);

		const { data } = await list({ departmentId: hr });
		expect(new Set(data.map((event: { departmentId: string }) => event.departmentId))).toEqual(
			new Set([hr]),
		);
		expect((await list({})).status).toBe(403);
		expect((await list({ departmentId: it_ })).status).toBe(403);

		const [foreign] = await world.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.departmentId, it_));
		expect((await list({ departmentId: hr, cursor: foreign?.id })).status).toBe(400);
	});
});

describe("export", () => {
	const march = { from: "2026-03-01T00:00:00Z", to: "2026-03-02T00:00:00Z" };

	it("gives one line per event, oldest first, and is recorded", async () => {
		await at("11:00:00", "second");
		await at("10:00:00", "first", { id: "00000000-0000-4000-8000-000000000001" });
		await world.db.execute(sql`
			insert into audit_events (at, request_id, action, result, detail)
			select '2026-03-01T12:00:00Z', 'bulk', 'many', 'allowed', '{}' from generate_series(1, 2000)`);

		let text = "";
		for await (const piece of await exportAudit(await ctxOf(ownerId), march)) text += piece;
		const lines = text.trimEnd().split("\n");
		const events = lines.map((line) => JSON.parse(line));

		expect(lines).toHaveLength(2002);
		expect(new Set(events.map(({ id }) => id)).size).toBe(2002);
		expect(events.slice(0, 2).map(({ action }) => action)).toEqual(["first", "second"]);
		expect(events[0]).toMatchObject({
			at: "2026-03-01T10:00:00.000000Z",
			id: "00000000-0000-4000-8000-000000000001",
			requestId: "old",
		});
		const [record] = await world.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.action, "audit.exported"));
		expect(record).toMatchObject({ actorId: ownerId, detail: march });
	});

	it("streams over HTTP", async () => {
		await at("10:00:00", "first");
		const input = encodeURIComponent(JSON.stringify({ 0: march }));
		const response = await world.app.handle(
			new Request(`http://localhost/trpc/audit.export?batch=1&input=${input}`, {
				headers: {
					cookie: [...owner.cookies]
						.map(([name, value]) => `${name}=${value}`)
						.join("; "),
					"trpc-accept": "application/jsonl",
				},
			}),
		);

		expect(response.status).toBe(200);
		let text = "";
		// Not response.text(): under Node, tRPC's stream holds strings, which that refuses.
		for await (const piece of response.body as unknown as AsyncIterable<unknown>) {
			text += typeof piece === "string" ? piece : Buffer.from(piece as Uint8Array).toString();
		}
		expect(text).toContain("2026-03-01T10:00:00.000000Z");
	});

	it("refuses without the right, and a range that is too long or backwards", async () => {
		const bob = await ctxOf(await world.person("bob@example.com"));
		const own = await ctxOf(ownerId);

		await expect(exportAudit(bob, march)).rejects.toMatchObject({ code: "FORBIDDEN" });
		for (const range of [
			{ from: march.from, to: "2026-04-02T00:00:00Z" },
			{ from: march.to, to: march.from },
			{ from: march.from },
		]) {
			await expect(exportAudit(own, range)).rejects.toMatchObject({ code: "BAD_REQUEST" });
		}
	});
});

describe("checking the seals", () => {
	it("tells an auditor the result, and records it", async () => {
		const signer = localSigner(
			generateKeyPairSync("ed25519")
				.privateKey.export({ type: "pkcs8", format: "pem" })
				.toString(),
		);
		const verifier = {
			archive: new MemoryArchive(),
			keys: readPublicKeys([signer.publicKey]),
		};
		await sealNext({ db: world.db, signer, ...verifier });
		const result = await verifyAudit(await ctxOf(ownerId), { from: 1, to: 1000 }, verifier);

		expect(result).toEqual({ ok: true, checked: 1, lastNumber: 1 });
		const [record] = await world.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.action, "audit.verified"));
		expect(record?.detail).toEqual({ from: 1, to: 1000, ok: true, checked: 1, lastNumber: 1 });
	});

	it("refuses others, too many at once, and says when no archive is set up", async () => {
		await world.person("bob@example.com");
		const bob = await world.signIn("bob@example.com");

		expect((await bob.call("audit.verify", { from: 1, to: 2 })).status).toBe(403);
		expect((await owner.call("audit.verify", { from: 1, to: 1001 })).status).toBe(400);
		expect((await owner.call("audit.verify", { from: 1, to: 2 })).status).toBe(503);
	});
});
