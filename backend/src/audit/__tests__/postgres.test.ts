import { generateKeyPairSync } from "node:crypto";
import { eq } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { registerAction, requestOrRun } from "../../approvals/engine";
import { loadAccess } from "../../auth/access";
import * as schema from "../../db/schema";
import { logger } from "../../lib/logger";
import { CreateDepartmentInput } from "../../models/people";
import { approve } from "../../services/approval.service";
import { writeAudit } from "../../services/audit.service";
import type { ServiceCtx } from "../../services/context";
import { localSigner, readPublicKeys } from "../seal";
import { sealNext } from "../sealing";
import { verifySeals } from "../verify";
import { MemoryArchive } from "./memoryArchive";

/**
 * PGlite has one connection, so what depends on two needs a server. Set TEST_POSTGRES_URL
 * to an administrator's address; a database is made there and dropped afterwards.
 */
const server = process.env.TEST_POSTGRES_URL;
const name = "paperwasp_audit_test";

describe.skipIf(!server)("on a real server", () => {
	let pool: Pool;
	let db: NodePgDatabase<typeof schema>;

	const admin = async (statement: string) => {
		const client = new Client({ connectionString: server });
		await client.connect();
		await client.query(statement).finally(() => client.end());
	};

	beforeAll(async () => {
		await admin(`drop database if exists ${name}`);
		await admin(`create database ${name}`);
		const url = new URL(server ?? "");
		url.pathname = `/${name}`;
		pool = new Pool({ connectionString: url.href, max: 5 });
		db = drizzle(pool, { schema });
		await migrate(db, {
			migrationsFolder: new URL("../../../drizzle", import.meta.url).pathname,
		});
	});
	afterAll(async () => {
		await pool.end();
		await admin(`drop database ${name}`);
	});

	it("seals an event that a long transaction commits late", async () => {
		const archive = new MemoryArchive();
		const signer = localSigner(
			generateKeyPairSync("ed25519")
				.privateKey.export({ type: "pkcs8", format: "pem" })
				.toString(),
		);
		const deps = { db, archive, signer, keys: readPublicKeys([signer.publicKey]) };
		const record = (tx: Pick<typeof db, "insert">, action: string) =>
			writeAudit(tx as typeof db, { actor: null, requestId: "test" }, { action });

		await record(db, "before");
		await db.transaction(async (slow) => {
			await record(slow, "slow");
			await record(db, "during");
			await sealNext(deps);
			// "during" has committed, but waits behind "slow", which has a lower number.
			expect(await sealNext(deps)).toBeUndefined();
			expect([...archive.files.values()].map(({ text }) => text).join("")).not.toContain(
				'"during"',
			);
		});
		// Other programs on this server can hold the next seal back for a moment.
		await vi.waitFor(
			async () => {
				await sealNext(deps);
				const sealed = [...archive.files.values()].map(({ text }) => text).join("");
				for (const action of ["before", "slow", "during"]) {
					expect(sealed.split(`"action":"${action}"`)).toHaveLength(2);
				}
			},
			{ timeout: 10_000, interval: 100 },
		);
		expect(await verifySeals(deps, { from: 1, to: 10 })).toMatchObject({ ok: true });
	});

	it("lets one sealer work at a time", async () => {
		const signer = localSigner(
			generateKeyPairSync("ed25519")
				.privateKey.export({ type: "pkcs8", format: "pem" })
				.toString(),
		);
		await db.delete(schema.auditSeals);
		const archive = new MemoryArchive();
		const deps = { db, archive, signer, keys: readPublicKeys([signer.publicKey]) };
		// Sealing waits for every open transaction on the server, also those of other programs.
		const sealed = await vi.waitFor(
			async () => {
				const results = await Promise.all([1, 2, 3].map(() => sealNext(deps)));
				const done = results.filter(Boolean);
				if (done.length === 0) throw new Error("Nothing could be sealed yet");

				return done;
			},
			{ timeout: 15_000, interval: 200 },
		);

		expect(sealed).toHaveLength(1);
		expect(await db.select().from(schema.auditSeals)).toHaveLength(1);
	});

	it("runs an action once when two people approve it at the same moment", async () => {
		const [role] = await db
			.select()
			.from(schema.roles)
			.where(eq(schema.roles.name, "Administrator"));
		const people = await db
			.insert(schema.users)
			.values(["a", "b", "c"].map((who) => ({ email: `${who}@example.com`, name: who })))
			.returning();
		await db
			.insert(schema.userRoles)
			.values(people.map(({ id }) => ({ userId: id, roleId: role?.id ?? "" })));

		const contexts = await Promise.all(
			people.map(async ({ id, email }): Promise<ServiceCtx> => {
				const now = new Date();
				const access = await loadAccess(db, id);

				return {
					db,
					log: logger,
					mailer: { send: async () => {} },
					actor: {
						id,
						email,
						sessionId: crypto.randomUUID(),
						access,
						emailCodeAt: now,
						authenticatorAt: now,
					},
					requestId: `call-${email}`,
					surface: "all",
					userAgent: null,
				};
			}),
		);
		const [asker, ...approvers] = contexts;
		if (!asker) throw new Error("Nobody to ask");
		const action = registerAction({
			name: "test.department",
			schema: CreateDepartmentInput,
			needs: () => [{ permission: "departments.manage" }],
			execute: async (_ctx, tx, input) => {
				await tx
					.insert(schema.departments)
					.values({ name: `${input.name} ${crypto.randomUUID()}` });
			},
		});
		const result = await requestOrRun(asker, action, { name: "HR" }, "For the test");
		if (!result) throw new Error("It ran without a second person");

		const decisions = await Promise.allSettled(
			approvers.map((ctx) => approve(ctx, { approvalId: result.approvalId })),
		);

		expect(decisions.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
		expect(await db.select().from(schema.departments)).toHaveLength(1);
	});
});
