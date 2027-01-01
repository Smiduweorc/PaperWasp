import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { approvals, auditEvents, roles, userRoles } from "../../db/schema";
import { type Browser, World } from "../../test/world";
import { usableApproval } from "../engine";

const reason = "Requested in ticket 12";

let world: World;
let owner: Browser;
let ownerId: string;

beforeEach(async () => {
	world = await World.create();
	ownerId = await world.person("owner@example.com", "Owner");
	owner = (await world.signInFully("owner@example.com")).browser;
});

const auditor = { name: "Auditor", permissions: ["audit.view_all"], reason };
const roleNamed = async (name: string) =>
	(await world.db.select().from(roles).where(eq(roles.name, name)))[0];
const events = (action: string) =>
	world.db.select().from(auditEvents).where(eq(auditEvents.action, action));
const statusOf = async (id: string) =>
	(await world.db.select().from(approvals).where(eq(approvals.id, id)))[0]?.status;

async function admin(email: string) {
	const id = await world.person(email, "Administrator");

	return { id, browser: (await world.signInFully(email)).browser };
}

async function pending(browser: Browser, procedure: string, input: object): Promise<string> {
	const { approvalId } = await browser.ok(procedure, input);
	expect(await statusOf(approvalId)).toBe("pending");

	return approvalId;
}

describe("with one person who can approve", () => {
	it("runs at once, without a reason", async () => {
		await owner.ok("roles.create", { name: "Auditor", permissions: ["audit.view_all"] });

		expect((await roleNamed("Auditor"))?.permissions).toEqual(["audit.view_all"]);
		expect(await world.db.select().from(approvals)).toEqual([]);
	});
});

describe("with two", () => {
	let ada: { id: string; browser: Browser };

	beforeEach(async () => {
		ada = await admin("ada@example.com");
	});

	it("runs exactly what was asked, once approved", async () => {
		const approvalId = await pending(owner, "roles.create", auditor);
		expect(await roleNamed("Auditor")).toBeUndefined();
		expect(await events("role.created")).toEqual([]);

		await ada.browser.ok("approvals.approve", { approvalId });

		expect((await roleNamed("Auditor"))?.permissions).toEqual(["audit.view_all"]);
		expect(await statusOf(approvalId)).toBe("approved");
		expect(await events("role.created")).toMatchObject([
			{ actorId: ownerId, sessionId: null, detail: { approvalId, reason } },
		]);
		expect(await events("approval.approved")).toMatchObject([{ actorId: ada.id }]);
	});

	it("needs a reason", async () => {
		const reply = await owner.call("roles.create", { ...auditor, reason: undefined });

		expect(reply.status).toBe(400);
	});

	it("does not ask for permissions that are not protected", async () => {
		await owner.ok("roles.create", { name: "Viewer", permissions: ["people.view"] });

		expect(await roleNamed("Viewer")).toBeDefined();
	});

	it("asks when a role gains a protected permission, and when it loses one", async () => {
		const { id: roleId } = await owner.ok("roles.create", { name: "Mix", permissions: [] });
		const more = { roleId, permissions: ["audit.export", "people.view"], reason };
		const approvalId = await pending(owner, "roles.update", more);
		await ada.browser.ok("approvals.approve", { approvalId });
		const less = { roleId, permissions: ["people.view"], reason };
		const second = await pending(owner, "roles.update", less);
		await ada.browser.ok("approvals.approve", { approvalId: second });

		expect((await roleNamed("Mix"))?.permissions).toEqual(["people.view"]);
	});

	it("asks when a person gets a role with one, and when it is taken", async () => {
		const bobId = await world.person("bob@example.com");
		const { id } = await world.role("Administrator");
		const approvalId = await pending(owner, "people.setRoles", {
			userId: bobId,
			roleIds: [id],
			reason,
		});
		await ada.browser.ok("approvals.approve", { approvalId });
		const taken = { userId: bobId, roleIds: [], reason };
		expect(await pending(owner, "people.setRoles", taken)).toBeDefined();
	});

	it("refuses the requester, and records it", async () => {
		const approvalId = await pending(owner, "roles.create", auditor);

		expect((await owner.call("approvals.approve", { approvalId })).status).toBe(403);
		expect((await owner.call("approvals.refuse", { approvalId, reason })).status).toBe(403);
		expect(await statusOf(approvalId)).toBe("pending");
		expect(await events("approvals.decide")).toMatchObject([
			{ result: "refused", actorId: ownerId },
			{ result: "refused", actorId: ownerId },
		]);
	});

	it("refuses people without the right to decide", async () => {
		const approvalId = await pending(owner, "roles.create", auditor);
		await world.person("bob@example.com");
		const bob = await world.signIn("bob@example.com");

		expect((await bob.call("approvals.approve", { approvalId })).status).toBe(403);
		expect((await bob.get("approvals.list", {})).status).toBe(403);
		expect((await bob.call("approvals.withdraw", { approvalId })).status).toBe(404);
	});

	it.each([
		["lost the right", () => world.db.delete(userRoles).where(eq(userRoles.userId, ada.id))],
		["was disabled", () => owner.ok("people.disable", { userId: ada.id, reason })],
	])("refuses when the requester %s in the meantime", async (_name, change) => {
		const approvalId = await pending(ada.browser, "roles.create", auditor);
		await change();

		expect((await owner.call("approvals.approve", { approvalId })).status).toBe(403);
		expect(await statusOf(approvalId)).toBe("refused");
		expect(await roleNamed("Auditor")).toBeUndefined();
	});

	it("stays open when it cannot run any more", async () => {
		const approvalId = await pending(owner, "roles.create", auditor);
		await owner.ok("roles.create", { name: "Auditor", permissions: [] });

		expect((await ada.browser.call("approvals.approve", { approvalId })).status).toBe(409);
		expect(await statusOf(approvalId)).toBe("pending");
	});

	it("does not store a request that could not run", async () => {
		const { id } = await world.role("Owner");
		const input = { roleId: id, permissions: ["administrator", "audit.export"], reason };

		expect((await owner.call("roles.update", input)).status).toBe(403);
		expect(await world.db.select().from(approvals)).toEqual([]);
	});

	it("gives the open request when asked twice", async () => {
		const first = await pending(owner, "roles.create", auditor);

		expect(await pending(owner, "roles.create", auditor)).toBe(first);
		expect(await pending(owner, "roles.create", { ...auditor, name: "B" })).not.toBe(first);
	});

	it("runs once when approved twice", async () => {
		const eve = await admin("eve@example.com");
		const approvalId = await pending(owner, "roles.create", auditor);
		const replies = await Promise.all(
			[ada.browser, eve.browser].map((b) => b.call("approvals.approve", { approvalId })),
		);

		expect(replies.map((reply) => reply.status).sort()).toEqual([200, 409]);
		expect(await events("role.created")).toHaveLength(1);
	});

	it("does nothing once refused, withdrawn or expired", async () => {
		const ask = (name: string) => pending(owner, "roles.create", { ...auditor, name });
		const [refused, withdrawn, expired] = [await ask("A"), await ask("B"), await ask("C")];
		await ada.browser.ok("approvals.refuse", { approvalId: refused, reason });
		await owner.ok("approvals.withdraw", { approvalId: withdrawn });
		await world.db
			.update(approvals)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(eq(approvals.id, expired));

		for (const approvalId of [refused, withdrawn, expired]) {
			const reply = await ada.browser.call("approvals.approve", { approvalId });
			expect(reply.status).toBe(409);
		}
		const list = (await ada.browser.get("approvals.list", {})).data;
		expect(list.map((row: { status: string }) => row.status)).toEqual([
			"expired",
			"withdrawn",
			"refused",
		]);
		expect(await events("approval.expired")).toHaveLength(1);
	});

	it("lists only your own when asked for", async () => {
		await pending(owner, "roles.create", auditor);

		expect((await ada.browser.get("approvals.list", { mine: true })).data).toEqual([]);
		expect((await owner.get("approvals.list", { mine: true })).data).toHaveLength(1);
	});

	it("shows one request to its requester and to people who may decide", async () => {
		const approvalId = await pending(owner, "roles.create", auditor);
		await world.person("bob@example.com");
		const bob = await world.signIn("bob@example.com");

		for (const { browser } of [{ browser: owner }, ada]) {
			const found = await browser.get("approvals.byId", { approvalId });
			expect(found.data).toMatchObject({ id: approvalId, status: "pending" });
		}
		expect((await bob.get("approvals.byId", { approvalId })).status).toBe(403);
	});

	it("asks before shortening retention or switching itself off", async () => {
		const set = (values: object) => ({ set: values, reason });
		await owner.ok("settings.change", set({ jobHistoryDays: 100 }));
		await pending(owner, "settings.change", set({ jobHistoryDays: 99 }));
		await pending(owner, "settings.change", { set: {}, reset: ["jobHistoryDays"], reason });
		const off = await pending(owner, "settings.change", set({ twoPersonApproval: "off" }));
		expect((await owner.get("settings.get", {})).data.own).toEqual({ jobHistoryDays: 100 });

		await ada.browser.ok("approvals.approve", { approvalId: off });
		await owner.ok("roles.create", auditor);
		expect(await roleNamed("Auditor")).toBeDefined();
	});
});

it("rolls back what the rehearsal wrote", async () => {
	await admin("ada@example.com");
	await owner.ok("roles.create", auditor);

	const trail = await world.db
		.select()
		.from(auditEvents)
		.where(and(eq(auditEvents.actorId, ownerId), eq(auditEvents.targetType, "role")));
	expect(trail).toEqual([]);
});

it("lets only the requester use an approval, for that input and until it ends", async () => {
	const input = { fileId: "a", departmentId: "b" };
	const row = {
		action: "file.open_others",
		input,
		reason,
		status: "approved" as const,
		requestedById: ownerId,
		expiresAt: new Date(),
	};
	const usable = (extra: object = {}) =>
		usableApproval(world.db, { action: row.action, input, requestedById: ownerId, ...extra });
	await world.db.insert(approvals).values({ ...row, usableUntil: new Date(Date.now() - 1000) });
	await world.db.insert(approvals).values({ ...row, status: "refused" });
	expect(await usable()).toBeUndefined();

	const usableUntil = new Date(Date.now() + 60_000);
	await world.db.insert(approvals).values({ ...row, usableUntil });
	expect(await usable()).toMatchObject({ usableUntil });
	expect(await usable({ input: { departmentId: "b", fileId: "a" } })).toBeDefined();
	expect(await usable({ input: { ...input, fileId: "c" } })).toBeUndefined();
	expect(await usable({ action: "other" })).toBeUndefined();
	expect(await usable({ requestedById: crypto.randomUUID() })).toBeUndefined();
});
