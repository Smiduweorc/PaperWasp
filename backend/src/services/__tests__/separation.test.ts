import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
	approvals,
	auditEvents,
	departmentMembers,
	departmentOverrides,
	files,
	jobs,
	sessions,
	settingVersions,
	storageDays,
} from "../../db/schema";
import { expireFiles, expireHistory, overdueSeconds } from "../../dispatch/expire";
import { logger } from "../../lib/logger";
import { type Browser, World } from "../../test/world";

/** Ways for one person to get around the others, each tried from start to end. */
const reason = "Asked for by phone";
let world: World;
let owner: Browser;
let ownerId: string;
let departmentId: string;

beforeEach(async () => {
	world = await World.create();
	ownerId = await world.person("owner@example.com", "Owner");
	owner = (await world.signInFully("owner@example.com")).browser;
	departmentId = (await owner.ok("departments.create", { name: "Finance" })).id;
});

const file = (owner: { ownerId?: string; serviceAccountId?: string }, extra = {}) => ({
	departmentId,
	...owner,
	kind: "result" as const,
	status: "ready" as const,
	name: "salaries.pdf",
	format: "pdf",
	size: 10,
	storageKey: crypto.randomUUID(),
	expiresAt: new Date(Date.now() + 60 * 60_000),
	...extra,
});
const oldCodes = () => world.db.update(sessions).set({ emailCodeAt: null, authenticatorAt: null });

describe("the two apps", () => {
	it("refuse each other's sessions and codes", async () => {
		const app = await world.signIn("owner@example.com", "user");
		expect((await app.get("account.me")).status).toBe(200);
		expect((await app.copy("admin").get("account.me")).status).toBe(401);
		expect((await app.copy("admin").call("session.refresh")).status).toBe(401);
		expect((await app.copy("user").call("session.refresh")).status).toBe(200);

		const { challengeId } = await app.ok("session.start", {
			email: "owner@example.com",
			method: "email",
		});
		const code = world.mailedCode("owner@example.com");
		const other = app.copy("admin");
		expect((await other.call("session.finish", { challengeId, code })).status).toBe(401);
	});

	it("let administrators change how they sign in only in the panel", async () => {
		const app = await world.signIn("owner@example.com", "user");
		const refused = await app.call("account.startAuthenticator");

		expect(refused.error?.message).toContain("admin panel");
	});
});

describe("the second person", () => {
	it("cannot be taken over by the first", async () => {
		const secondId = await world.person("second@example.com", "Administrator");
		const { browser: second } = await world.signInFully("second@example.com");
		const email = "owner+mine@example.com";

		const moved = await owner.ok("people.edit", { userId: secondId, email, reason });
		const reset = await owner.ok("people.resetAuthenticator", { userId: secondId, reason });
		expect(moved).toHaveProperty("approvalId", expect.any(String));
		expect(reset).toHaveProperty("approvalId", expect.any(String));
		expect((await second.get("account.me")).data.email).toBe("second@example.com");

		// A name is not a way in.
		await owner.ok("people.edit", { userId: secondId, name: "Sam", reason });
	});

	it("lets an address be changed with approval, and then tells the old address", async () => {
		await world.person("second@example.com", "Owner");
		const { browser: second } = await world.signInFully("second@example.com");
		const adaId = await world.person("ada@example.com");
		const change = { userId: adaId, email: "Ada.New@example.com", reason };
		const { approvalId } = await owner.ok("people.edit", change);

		expect(world.mails.some((mail) => mail.to === "ada@example.com")).toBe(false);
		await second.ok("approvals.approve", { approvalId });
		expect(world.mails.at(-1)).toMatchObject({ to: "ada@example.com" });
		expect((await owner.get("people.byId", { userId: adaId })).data.email).toBe(
			"ada.new@example.com",
		);
	});
});

describe("keys", () => {
	const key = (extra = {}) => ({
		name: "scanner",
		permissions: ["files.convert"],
		allowedRanges: [],
		days: 30,
		...extra,
	});

	it("do not let an administrator open a service account's files alone", async () => {
		await world.person("second@example.com", "Owner");
		const { browser: second } = await world.signInFully("second@example.com");
		const account = await owner.ok("serviceAccounts.create", { departmentId, name: "ERP" });
		const input = { serviceAccountId: account.id, ...key() };
		// Also while it is empty: the key would wait for the files.
		const early = await owner.ok("serviceAccounts.createKey", input);
		const [request] = (await second.get("approvals.list", {})).data;
		expect(request.reason).toContain('"ERP"');
		await second.ok("approvals.approve", { approvalId: early.approvalId });
		const { id: keyId } = await owner.ok("serviceAccounts.createKey", input);
		await world.db.insert(files).values(file({ serviceAccountId: account.id }));
		await world.db.update(approvals).set({ usableUntil: new Date(0) });

		const asked = await owner.ok("serviceAccounts.createKey", input);
		expect(asked.key).toBeUndefined();
		expect((await owner.ok("apiKeys.regenerate", { keyId, days: 7 })).key).toBeUndefined();
		// Joining the department does not help.
		await world.db.insert(departmentMembers).values({ departmentId, userId: ownerId });
		expect((await owner.ok("serviceAccounts.createKey", input)).key).toBeUndefined();

		await second.ok("approvals.approve", { approvalId: asked.approvalId });
		// One approval makes one key, also when two are asked for at once.
		const both = await Promise.all([
			owner.call("serviceAccounts.createKey", input),
			owner.call("serviceAccounts.createKey", input),
		]);
		expect(both.filter(({ data }) => data?.key)).toHaveLength(1);
		expect(both.every(({ status }) => status === 200 || status === 409)).toBe(true);
		expect((await owner.ok("serviceAccounts.createKey", input)).key).toBeUndefined();

		await oldCodes();
		const late = await owner.call("serviceAccounts.createKey", input);
		expect(late.error?.data.confirmationRequired).toBe(true);
	});

	it("of a service account need approval from a lead too, and are announced to the department's other leads", async () => {
		const leads = {
			name: "Leads",
			permissions: ["department.service_accounts", "files.convert"],
		};
		await world.person("second@example.com", "Owner");
		const { id: roleId } = await owner.ok("roles.create", leads);
		const ids = [];
		for (const email of ["lin@example.com", "second@corp.example", "tom@example.com"]) {
			const userId = await world.person(email);
			await owner.ok("departments.setMember", { departmentId, userId, member: true });
			ids.push(userId);
		}
		await owner.ok("roles.changeMembers", { roleId, add: ids.slice(0, 2), remove: [] });
		await world.db.update(departmentMembers).set({ joinedAt: new Date(0) });

		const puppet = await world.signIn("second@corp.example");
		const account = await puppet.ok("serviceAccounts.create", { departmentId, name: "ERP" });
		const wanted = { serviceAccountId: account.id, ...key() };
		const asked = await puppet.ok("serviceAccounts.createKey", wanted);
		expect(asked.key).toBeUndefined();
		await owner.ok("approvals.approve", { approvalId: asked.approvalId });
		const made = await puppet.ok("serviceAccounts.createKey", wanted);
		expect(made.key).toMatch(/^pw_/);
		// The web app takes one for a request that still waits, and would not show the key.
		expect(made).not.toHaveProperty("approvalId");
		const told = world.mails.filter(({ subject }) => subject.includes("new key"));
		expect(told.map(({ to }) => to)).toEqual(["lin@example.com"]);
		expect(told[0]?.text).not.toContain(made.key);
	});

	it("can be narrowed for another person, never widened", async () => {
		const role = { name: "Key makers", permissions: ["account.api_keys"] };
		const { id: roleId } = await owner.ok("roles.create", role);
		const adaId = await world.person("ada@example.com");
		await owner.ok("departments.setMember", { departmentId, userId: adaId, member: true });
		await owner.ok("roles.changeMembers", { roleId, add: [adaId], remove: [] });
		const ada = await world.signIn("ada@example.com");
		const own = { departmentId, ...key({ allowedRanges: ["10.0.0.0/8"] }) };
		const { id: keyId } = await ada.ok("apiKeys.create", own);
		const change = (browser: Browser, allowedRanges: string[]) =>
			browser.call("apiKeys.update", { keyId, allowedRanges });

		for (const wider of [
			[],
			["0.0.0.0/0"],
			["10.0.0.0/8", "192.168.0.0/16"],
			["::/0"],
			["::ffff:10.0.0.0/96"],
			["::ffff:a00:0/97"],
		]) {
			expect((await change(owner, wider)).status, String(wider)).toBe(403);
		}
		expect((await change(owner, ["::ffff:10.0.0.0/90"])).status).toBe(400);
		expect((await change(owner, ["::ffff:10.1.0.0/112"])).status).toBe(200);

		await oldCodes();
		expect((await change(ada, ["10.1.2.0/24"])).status).toBe(200);
		expect((await change(ada, [])).error?.data.confirmationRequired).toBe(true);
	});
});

it("does not let strangers fill the audit trail", async () => {
	const count = async () => (await world.db.select().from(auditEvents)).length;
	const before = await count();
	const stranger = owner.copy();
	stranger.cookies.clear();

	for (let tries = 0; tries < 5; tries++) {
		const guess = { challengeId: crypto.randomUUID(), code: "12345678" };
		expect((await stranger.call("session.finish", guess)).status).toBe(401);
	}
	expect(await count()).toBe(before);

	const { challengeId } = await stranger.ok("session.start", {
		email: "owner@example.com",
		method: "email",
	});
	await stranger.call("session.finish", { challengeId, code: "00000000" });
	expect(await count()).toBe(before + 1);

	const nobody = { email: "nobody@example.com", method: "email" };
	const made = await stranger.ok("session.start", nobody);
	await stranger.call("session.finish", { challengeId: made.challengeId, code: "00000000" });
	expect(await count()).toBe(before + 1);
});

describe("storage", () => {
	it("is limited for each department", async () => {
		await owner.ok("settings.change", { set: { maxStoredBytes: 1000 }, reason });
		const upload = (size: number) =>
			owner.call("files.createUpload", { departmentId, name: "a.png", size });
		await world.db.insert(departmentMembers).values({ departmentId, userId: ownerId });

		expect((await upload(600)).status).toBe(200);
		expect((await upload(600)).error?.message).toContain("no storage space left");
		expect((await upload(400)).status).toBe(200);
		await world.db.insert(storageDays).values({
			day: new Date().toISOString().slice(0, 10),
			departmentId,
			files: 1,
			bytes: 1000,
		});
		expect((await upload(1)).status).toBe(409);
	});

	it("loses everything that is past its time in one round", async () => {
		const late = { expiresAt: new Date(Date.now() - 60 * 60_000) };
		const rows = Array.from({ length: 450 }, () => file({ ownerId }, late));
		await world.db.insert(files).values(rows);
		expect(await overdueSeconds(world.db)).toBeGreaterThan(3_500);

		// More than a whole batch that the storage refuses, and all of them the oldest.
		const older = { expiresAt: new Date(Date.now() - 2 * 60 * 60_000) };
		const refused = Array.from({ length: 250 }, () => file({ ownerId }, older));
		await world.db.insert(files).values(refused);
		const stuck = new Set<string>(refused.map(({ storageKey }) => storageKey));
		const { remove } = world.storage;
		world.storage.remove = async (key) => {
			if (stuck.has(key)) throw new Error("refused");
		};
		expect(await expireFiles(world.db, world.storage, logger)).toBe(450);
		expect(await overdueSeconds(world.db)).toBeGreaterThan(7_000);
		world.storage.remove = remove;
		expect(await expireFiles(world.db, world.storage, logger)).toBe(0);
		await world.db.update(files).set({ deleteAgainAt: new Date(0) });
		expect(await expireFiles(world.db, world.storage, logger)).toBe(250);
		expect(await overdueSeconds(world.db)).toBe(0);
	});
});

describe("history", () => {
	const left = async () => (await world.db.select().from(jobs)).length;
	const addJobs = (count: number, daysAgo: number) =>
		world.db.insert(jobs).values(
			Array.from({ length: count }, () => ({
				departmentId,
				createdById: ownerId,
				status: "completed" as const,
				taskCount: 1,
				keepHours: 1,
				requestHash: "x",
				finishedAt: new Date(Date.now() - daysAgo * 24 * 60 * 60_000),
			})),
		);

	it("ends when the department says so, all of it in one round", async () => {
		await addJobs(1_500, 10);
		await addJobs(3, 0);
		expect(await expireHistory(world.db)).toBe(0);

		const set = { jobHistoryDays: 1 };
		await owner.ok("settings.change", { departmentId, set, reason });
		expect(await expireHistory(world.db)).toBe(1_500);
		expect(await left()).toBe(3);
	});

	it("is kept when the settings cannot be read", async () => {
		await addJobs(3, 200);
		await world.db.insert(settingVersions).values({
			departmentId: null,
			values: { jobHistoryDays: "many" } as never,
			reason,
		});

		await expect(expireHistory(world.db)).rejects.toThrow();
		expect(await left()).toBe(3);
	});
});

it("asks the indexes, not the whole table, for what grows every day", async () => {
	await world.db.execute(sql`set enable_seqscan = off`);
	const plan = async (query: ReturnType<typeof sql>) =>
		JSON.stringify((await world.db.execute(sql`explain ${query}`)).rows);

	expect(
		await plan(
			sql`select count(*) from tasks where status in ('waiting', 'queued', 'running') group by queue, status`,
		),
	).toContain("tasks_backlog_idx");
	expect(
		await plan(
			sql`select id from jobs where department_id = ${departmentId} and created_by_id = ${ownerId}
				order by created_at desc, id desc limit 50`,
		),
	).toContain("jobs_creator_idx");
	expect(
		await plan(
			sql`select id from files where department_id = ${departmentId} and deleted_at < now()`,
		),
	).toContain("files_deleted_idx");
});

describe("emails", () => {
	it("cannot carry a message in somebody's name", async () => {
		const name = "IT Security\n\nSign in at evil.example";
		expect((await owner.call("account.changeName", { name })).status).toBe(400);
		const invited = { email: "x@example.com", name };
		expect((await owner.call("people.invite", invited)).status).toBe(400);
		for (const link of ['IT" (it@x.example)', "see https://evil.example"]) {
			expect((await owner.call("account.changeName", { name: link })).status).toBe(400);
		}
		await owner.ok("account.changeName", { name: "می\u200cخواهم" });
		await owner.ok("account.changeName", { name: "Zoë O'Neill 王" });
	});

	it("about requests stop when one person asks again and again", async () => {
		const secondId = await world.person("second@example.com", "Administrator");
		for (let tries = 0; tries < 8; tries++) {
			const change = { userId: secondId, email: `n${tries}@example.com`, reason };
			const { approvalId } = await owner.ok("people.edit", change);
			await owner.ok("approvals.withdraw", { approvalId });
		}
		const asked = world.mails.filter(({ subject }) => subject.includes("approval"));
		expect(asked).toHaveLength(5);
	});
});

it("needs a second person to reset somebody whose power comes from a department", async () => {
	await world.person("second@example.com", "Owner");
	const adaId = await world.person("ada@example.com");
	await owner.ok("departments.setMember", { departmentId, userId: adaId, member: true });
	await world.signInFully("ada@example.com");
	await world.db
		.insert(departmentOverrides)
		.values({ departmentId, userId: adaId, allow: ["files.open_others"], deny: [] });

	const reset = await owner.ok("people.resetAuthenticator", { userId: adaId, reason });
	expect(reset).toHaveProperty("approvalId", expect.any(String));
});
