import { eq, getTableColumns, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { auditEvents, users } from "../../db/schema";
import { type Browser, World } from "../../test/world";

const reason = "Requested in ticket 12";

let world: World;
let owner: Browser;
let bobId: string;

beforeEach(async () => {
	world = await World.create();
	await world.person("owner@example.com", "Owner");
	bobId = await world.person("bob@example.com");
	owner = (await world.signInFully("owner@example.com")).browser;
});

const status = async (browser: Browser, procedure: string, input?: unknown) =>
	(await browser.call(procedure, input)).status;
const events = (action: string) =>
	world.db.select().from(auditEvents).where(eq(auditEvents.action, action));

/** Somebody who manages roles, but is not an administrator. */
async function manager() {
	const role = await owner.ok("roles.create", {
		name: "Manager",
		permissions: ["roles.manage", "people.view", "people.edit", "people.disable"],
	});
	const id = await world.person("mia@example.com", "Manager");
	const { browser } = await world.signInFully("mia@example.com");

	return { id, roleId: role.id as string, browser };
}

describe("changes to a person take effect at once", () => {
	it.each([
		["disabling", "people.disable", {}],
		["ending their sessions", "people.endSessions", {}],
		["a new address", "people.edit", { email: "robert@example.com" }],
	])("%s signs them out", async (_name, procedure, extra) => {
		const bob = await world.signIn("bob@example.com");
		await owner.ok(procedure, { userId: bobId, reason, ...extra });

		expect((await bob.get("account.me")).status).toBe(401);
		expect(await status(bob, "session.refresh")).toBe(401);
	});

	it("a role change signs them out", async () => {
		const bob = await world.signIn("bob@example.com");
		const { id } = await world.role("Administrator");
		await owner.ok("people.setRoles", { userId: bobId, roleIds: [id] });

		expect((await bob.get("account.me")).status).toBe(401);
	});

	it("a disabled person gets no code, until enabled again", async () => {
		await owner.ok("people.disable", { userId: bobId, reason });
		await expect(world.signIn("bob@example.com")).rejects.toThrow();
		await owner.ok("people.enable", { userId: bobId, reason });
		await expect(world.signIn("bob@example.com")).resolves.toBeDefined();
	});

	it("an edited role counts on the next request, without signing in again", async () => {
		const role = await owner.ok("roles.create", {
			name: "Viewer",
			permissions: ["people.view"],
		});
		await world.person("val@example.com", "Viewer");
		const val = await world.signIn("val@example.com");

		expect((await val.get("people.list", {})).status).toBe(200);
		await owner.ok("roles.update", { roleId: role.id, permissions: [] });
		expect((await val.get("people.list", {})).status).toBe(403);
	});
});

describe("nobody raises their own rights", () => {
	it("refuses ordinary people, and records it", async () => {
		const bob = await world.signIn("bob@example.com");

		expect(await status(bob, "people.invite", { email: "x@example.com", name: "X" })).toBe(403);
		expect(await events("people.invite")).toMatchObject([
			{ result: "refused", actorId: bobId },
		]);
	});

	it("refuses protected actions without both codes", async () => {
		await world.person("two@example.com", "Owner");
		const halfway = await world.signIn("two@example.com");
		const reply = await halfway.call("roles.create", { name: "X", permissions: [] });

		expect(reply.status).toBe(403);
		expect(reply.error?.data.confirmationRequired).toBe(true);
	});

	it("keeps a role manager below their own rank", async () => {
		const { id, roleId, browser } = await manager();
		const [admin, bossId] = [
			await world.role("Administrator"),
			await world.person("boss@example.com", "Administrator"),
		];

		for (const [procedure, input] of [
			["roles.update", { roleId, permissions: ["administrator"] }],
			["roles.update", { roleId: admin.id, permissions: [] }],
			["roles.create", { name: "Trick", permissions: ["administrator"] }],
			["people.setRoles", { userId: id, roleIds: [admin.id] }],
			["people.setRoles", { userId: bobId, roleIds: [admin.id] }],
			["people.disable", { userId: bossId, reason }],
			["people.edit", { userId: bossId, email: "mine@example.com", reason }],
		] as const) {
			expect(await status(browser, procedure, input), procedure).toBe(403);
		}
	});

	it("refuses to assign a lower role that holds more than you do", async () => {
		const strong = await owner.ok("roles.create", {
			name: "Strong",
			permissions: ["settings.manage"],
		});
		const { browser } = await manager();
		// Below Manager in rank, but it holds something Manager does not.
		const roleIds = (await browser.get("roles.list")).data
			.filter((role: { name: string }) => ["Strong", "Manager"].includes(role.name))
			.map((role: { id: string }) => role.id);
		await owner.ok("roles.reorder", {
			roleIds: [(await world.role("Administrator")).id, ...roleIds.reverse()],
		});

		expect(
			await status(browser, "people.setRoles", { userId: bobId, roleIds: [strong.id] }),
		).toBe(403);
	});

	it("keeps strong permissions away from Everyone", async () => {
		const { id } = await world.role("Everyone");

		expect(
			await status(owner, "roles.update", { roleId: id, permissions: ["roles.manage"] }),
		).toBe(400);
	});

	it("keeps administrators out of departments nobody added them to", async () => {
		const department = await owner.ok("departments.create", { name: "HR" });
		const [me] = await world.db
			.select()
			.from(users)
			.where(eq(users.email, "owner@example.com"));
		const join = { departmentId: department.id, userId: me?.id, member: true };

		expect(await status(owner, "departments.setMember", join)).toBe(403);
	});

	it("does not hand opening files to Everyone in a department", async () => {
		const department = await owner.ok("departments.create", { name: "HR" });
		const { id: roleId } = await world.role("Everyone");
		const input = {
			departmentId: department.id,
			target: { roleId },
			allow: ["files.open_others"],
			deny: [],
		};

		expect(await status(owner, "departments.setOverride", input)).toBe(400);
	});
});

describe("departments", () => {
	it("changes one person's rights in one department only", async () => {
		const [hr, it_] = [
			await owner.ok("departments.create", { name: "HR" }),
			await owner.ok("departments.create", { name: "IT" }),
		];
		for (const { id: departmentId } of [hr, it_]) {
			await owner.ok("departments.setMember", { departmentId, userId: bobId, member: true });
		}
		await owner.ok("departments.setOverride", {
			departmentId: hr.id,
			target: { userId: bobId },
			allow: ["files.cancel_others"],
			deny: ["files.convert"],
		});

		const bob = await world.signIn("bob@example.com");
		const { departments } = (await bob.get("account.me")).data;
		const of = (id: string) =>
			departments.find((department: { id: string }) => department.id === id).permissions;

		expect(of(hr.id)).toEqual(["files.cancel_others"]);
		expect(of(it_.id)).toEqual(["files.convert"]);
	});
});

describe("the audit trail", () => {
	it("records who changed what, with old and new values", async () => {
		await owner.ok("people.edit", { userId: bobId, name: "Robert", reason });

		expect(await events("person.edited")).toMatchObject([
			{
				targetId: bobId,
				detail: { from: { name: "bob@example.com" }, to: { name: "Robert" }, reason },
			},
		]);
	});

	it("undoes the change when the record cannot be written", async () => {
		await world.db.execute(
			sql`alter table audit_events add constraint broken check (action <> 'person.edited') not valid`,
		);

		expect(await status(owner, "people.edit", { userId: bobId, name: "Robert", reason })).toBe(
			500,
		);
		const [bob] = await world.db.select().from(users).where(eq(users.id, bobId));
		expect(bob?.name).toBe("bob@example.com");
	});

	it("cannot be changed or deleted", async () => {
		await expect(world.db.delete(auditEvents)).rejects.toThrow();
		await expect(world.db.update(auditEvents).set({ action: "x" })).rejects.toThrow();
	});

	it("holds no code, secret or token", async () => {
		const { secret, recoveryCodes, browser } = await world.signInFully("bob@example.com");
		const { xid: _xid, ...columns } = getTableColumns(auditEvents);
		const trail = JSON.stringify(await world.db.select(columns).from(auditEvents));

		for (const value of [
			secret,
			...recoveryCodes,
			...browser.cookies.values(),
			world.mailedCode("bob@example.com"),
		]) {
			expect(trail).not.toContain(value);
		}
	});

	it("pages without repeating", async () => {
		for (const name of ["Rob", "Robert"]) {
			await owner.ok("people.edit", { userId: bobId, name, reason });
		}

		const first = (await owner.get("audit.list", { limit: 2 })).data;
		const next = (await owner.get("audit.list", { limit: 2, cursor: first[1].id })).data;

		expect(next).toHaveLength(2);
		expect(first.map((event: { id: string }) => event.id)).not.toContain(next[0].id);
	});
});
