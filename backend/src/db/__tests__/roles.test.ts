import { readFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROTECTED_PERMISSIONS } from "../../auth/permissions";
import { countUsage, measureStorage } from "../../dispatch/usage";
import * as schema from "../schema";
import { departments, files, storageDays, users } from "../schema";
import { type Scope, ScopedPool } from "../scope";

/** Needs a server, because PGlite signs in as its owner, whom no rule limits. */
const server = process.env.TEST_POSTGRES_URL;
const name = "paperwasp_roles_test";

async function run(url: string | undefined, statement: string) {
	const client = new Client({ connectionString: url });
	await client.connect();
	await client.query(statement).finally(() => client.end());
}

describe.skipIf(!server)("database roles", () => {
	const url = new URL(server ?? "postgres://unused/");
	url.pathname = `/${name}`;
	const pools = new Map<string, Pool>();
	const [design, sales] = [crypto.randomUUID(), crypto.randomUUID()];

	/** One connection, so that each caller gets the one the last caller used. */
	function as(role: string): Pool {
		const pool =
			pools.get(role) ??
			new Pool({ connectionString: url.href, max: 1, options: `-c role=paperwasp_${role}` });
		pools.set(role, pool);

		return pool;
	}
	const api = (scope: Scope) =>
		drizzle(new ScopedPool(as("api"), scope) as unknown as Pool, { schema });
	const upload = (departmentId: string) => ({
		departmentId,
		ownerId: crypto.randomUUID(),
		kind: "input" as const,
		status: "ready" as const,
		name: "a.png",
		format: "png",
		size: 1,
		storageKey: crypto.randomUUID(),
	});

	beforeAll(async () => {
		await run(server, `drop database if exists ${name}`);
		await run(server, `create database ${name}`);
		const owner = new Pool({ connectionString: url.href });
		const db = drizzle(owner, { schema });
		await migrate(db, {
			migrationsFolder: new URL("../../../drizzle", import.meta.url).pathname,
		});
		await run(
			url.href,
			await readFile(new URL("../../../../deploy/sql/roles.sql", import.meta.url), "utf8"),
		);
		await db.insert(departments).values([
			{ id: design, name: "Design" },
			{ id: sales, name: "Sales" },
		]);
		await db.insert(files).values([upload(design), upload(sales)]);
		await db.insert(users).values({ email: "ada@example.com", name: "Ada" });
		await owner.end();
	}, 60_000);

	afterAll(async () => {
		await Promise.all([...pools.values()].map((pool) => pool.end()));
		await run(server, `drop database ${name}`);
	});

	const seen = async (scope: Scope) =>
		(await api(scope).select().from(files)).map((file) => file.departmentId);

	it("shows a caller only their departments, also without a filter", async () => {
		expect(await seen([design])).toEqual([design]);
		expect(await seen([sales])).toEqual([sales]);
		expect((await seen("*")).length).toBe(2);
		// After an administrator, on the same connection.
		expect(await seen([])).toEqual([]);
	});

	it("lets the API lock a person for a new key, but not lift an administrator's block", async () => {
		await api([]).transaction((tx) => tx.select().from(users).for("update"));

		await expect(
			as("api").query("update users set api_keys_blocked_at = null"),
		).rejects.toThrow("permission denied");
	});

	it("counts usage as the Dispatcher, and shows the API only its departments", async () => {
		const dispatcher = drizzle(as("dispatcher"), { schema });
		await measureStorage(dispatcher);
		await countUsage(dispatcher);

		const days = await api([design]).select().from(storageDays);
		expect(days.map((day) => day.departmentId)).toEqual([design]);
	});

	it("keeps a transaction inside the scope, and the next caller out of it", async () => {
		const inside = await api([design]).transaction((tx) => tx.select().from(files));

		expect(inside).toHaveLength(1);
		expect(await seen([sales])).toEqual([sales]);
	});

	it("refuses to write into another department", async () => {
		await expect(api([design]).insert(files).values(upload(sales))).rejects.toThrow();
		await expect(api([design]).insert(files).values(upload(design))).resolves.toBeDefined();
	});

	it.each([
		["gateway", "select email from users"],
		["gateway", "select encrypted_secret from webhook_endpoints"],
		["dispatcher", "select * from authenticators"],
		["notifier", "select * from sessions"],
		["api", "insert into user_roles select id, id from users"],
		["api", "update users set disabled_at = null"],
		["api", "update approvals set status = 'approved'"],
		["api", "select * from audit_events"],
		["admin", "delete from audit_events"],
		["sealer", "delete from audit_events"],
		["sealer", "update audit_seals set hash = ''"],
	])("does not let the %s do: %s", async (role, statement) => {
		await expect(as(role).query(statement)).rejects.toThrow(/permission denied/);
	});

	it("keeps a taken-over API away from the admin panel and its people", async () => {
		const owner = new Client({ connectionString: url.href });
		await owner.connect();
		const { rows } = await owner.query(`with boss as (
				insert into users (email, name) values ('boss@example.com', 'Boss') returning id
			) insert into user_roles (user_id, role_id)
			select boss.id, roles.id from boss, roles where roles.name = 'Owner' returning user_id`);
		const boss = rows[0].user_id;
		const { rows: other } = await owner.query(
			"select id from users where email = 'ada@example.com'",
		);
		const listed = await owner.query(
			"select pg_get_functiondef('has_protected_permission'::regproc) as source",
		);
		await owner.end();

		for (const permission of PROTECTED_PERMISSIONS) {
			expect(listed.rows[0].source).toContain(`'${permission}'`);
		}

		const ada = other[0].id;
		await as("admin").query(
			`insert into authenticators (user_id, encrypted_secret) values ('${boss}', 'secret')`,
		);
		await as("admin").query(
			`insert into recovery_codes (code_hash, user_id) values ('hash', '${boss}')`,
		);
		await as("admin").query(`
			insert into code_challenges (purpose, email, surface, code_hash, expires_at)
			values ('sign_in', 'boss@example.com', 'admin', 'hash', now())`);
		const session = (userId: string, surface: string) => `
			insert into sessions (user_id, surface, access_token_id, access_expires_at, expires_at)
			values ('${userId}', '${surface}', 'x', now(), now() + interval '1 hour') returning id`;
		const refused = [
			session(boss, "admin"),
			session(ada, "all"),
			`insert into code_challenges (purpose, email, surface, expires_at)
				values ('sign_in', 'boss@example.com', 'admin', now())`,
			`update users set email = 'thief@example.com' where id = '${boss}'`,
			`insert into authenticators (user_id, encrypted_secret) values ('${boss}', 'x')`,
			`insert into recovery_codes (code_hash, user_id) values ('x', '${boss}')`,
			"update sessions set surface = 'admin'",
			`update authenticators set user_id = '${ada}'`,
			"update sessions set email_code_at = now(), authenticator_at = now() where surface = 'admin'",
			"update sessions set ended_at = null where surface = 'admin'",
			"create temp table user_roles (user_id uuid, role_id uuid)",
			"insert into setting_versions (values, reason) values ('{}', 'x')",
			`insert into approvals (action, input, requested_by_id, expires_at, status)
				values ('x', '{}', '${ada}', now(), 'approved')`,
		];

		await as("admin").query(session(boss, "admin"));
		for (const statement of refused) {
			await expect(as("api").query(statement), statement).rejects.toThrow(
				/permission denied/,
			);
		}

		await as("api").query(session(boss, "user"));
		await as("api").query(`update users set email = 'ada2@example.com' where id = '${ada}'`);
		for (const table of ["authenticators", "recovery_codes", "code_challenges"]) {
			expect((await as("api").query(`select * from ${table}`)).rows, table).toEqual([]);
			expect((await as("api").query(`delete from ${table}`)).rowCount, table).toBe(0);
			expect((await as("admin").query(`select * from ${table}`)).rows, table).toHaveLength(1);
		}
		const ended = await as("api").query(
			"update sessions set ended_at = now() where surface = 'admin'",
		);
		expect(ended.rowCount).toBe(1);
		// Somebody without such a role is still served, and only the role decides.
		await as("api").query(
			`insert into authenticators (user_id, encrypted_secret) values ('${ada}', 'x')`,
		);
		expect((await as("api").query("select * from authenticators")).rows).toHaveLength(1);
	});

	it("is not fooled by a temporary table with the name of a real one", async () => {
		const functions = await as("api").query(`
			select proname from pg_proc join pg_namespace n on n.oid = pronamespace
			where nspname = 'public' and (prosecdef or prosrc ~* 'from ')
				and not exists (
					select from unnest(proconfig) as c where c ~ '^search_path=.*, pg_temp$')`);

		expect(functions.rows).toEqual([]);
	});

	it("works for the processes that serve every department", async () => {
		for (const role of ["admin", "gateway", "dispatcher"]) {
			const { rows } = await drizzle(as(role)).execute(
				sql`select count(*)::int as n from files`,
			);
			expect(rows[0], role).toEqual({ n: 3 });
		}
	});
});
