import { eq, sql } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import { auditEvents, auditSeals, users } from "../../db/schema";
import { type Browser, World } from "../../test/world";

let world: World;
let first: Browser;
let second: Browser;
let secondId: string;

beforeEach(async () => {
	world = await World.create();
	await world.person("first@example.com", "Owner");
	secondId = await world.person("second@example.com", "Administrator");
	first = (await world.signInFully("first@example.com")).browser;
	second = (await world.signInFully("second@example.com")).browser;
});

it("asks a second person before an override opens other people's files", async () => {
	const { id: departmentId } = await first.ok("departments.create", { name: "Design" });
	const change = {
		departmentId,
		target: { userId: await world.person("ada@example.com") },
		allow: ["files.view_department"],
		deny: [],
	};
	expect(await first.ok("departments.setOverride", change)).toBeUndefined();

	const strong = { ...change, allow: ["files.open_others"], reason: "legal needs it" };
	expect(await first.ok("departments.setOverride", strong)).toHaveProperty("approvalId");

	const { overrides } = (await first.get("departments.overrides", { departmentId })).data;
	expect(overrides).toMatchObject([{ allow: ["files.view_department"] }]);
});

it("does not let an administrator act alone by disabling the other one", async () => {
	await first.ok("people.disable", { userId: secondId, reason: "left the company" });
	const role = { name: "Auditor", permissions: ["audit.view_all"], reason: "yearly audit" };

	expect(await first.ok("roles.create", role)).toHaveProperty("approvalId");

	const longAgo = new Date(Date.now() - 8 * 24 * 60 * 60_000);
	await world.db.update(users).set({ disabledAt: longAgo }).where(eq(users.id, secondId));
	expect(await first.ok("roles.create", role)).toHaveProperty("id");
});

it("asks the second person before the second person is demoted", async () => {
	const change = { userId: secondId, roleIds: [], reason: "no longer needed" };

	expect(await first.ok("people.setRoles", change)).toHaveProperty("approvalId");
	expect((await second.get("people.list", {})).status).toBe(200);
});

it("lets audit events leave the database only with a seal that is old enough", async () => {
	const expire = async () => {
		const { rows } = await world.db.execute<{ done: boolean }>(
			sql`select expire_audit_seal(30) as done`,
		);

		return rows[0]?.done;
	};
	const count = () => world.db.$count(auditEvents);
	const before = await count();
	expect(before).toBeGreaterThan(0);
	expect(await expire()).toBe(false);

	const seal = {
		number: 1,
		fromXid: 0n,
		toXid: 9_000_000_000n,
		eventCount: before,
		previousHash: "-",
		hash: "-",
		signature: "-",
		keyId: "-",
		objectKey: "-",
	};
	await world.db.insert(auditSeals).values(seal);
	expect(await expire()).toBe(false);
	await world.db.update(auditSeals).set({ createdAt: new Date(0) });
	expect(await expire()).toBe(true);
	expect(await count()).toBe(0);

	await first.ok("departments.create", { name: "Later" });
	await expect(world.db.delete(auditEvents)).rejects.toThrow();
});
