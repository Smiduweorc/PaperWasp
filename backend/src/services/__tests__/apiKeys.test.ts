import { eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import { auditEvents, departmentMembers, sessions, userRoles } from "../../db/schema";
import { type Browser, World } from "../../test/world";

const reason = "Leaked in a repository";
let world: World;
let owner: Browser;
let ada: Browser;
let adaId: string;
let departmentId: string;
let makersId: string;

beforeEach(async () => {
	world = await World.create();
	await world.person("owner@example.com", "Owner");
	adaId = await world.person("ada@example.com");
	owner = (await world.signInFully("owner@example.com")).browser;
	departmentId = (await owner.ok("departments.create", { name: "Design" })).id;
	await owner.ok("departments.setMember", { departmentId, userId: adaId, member: true });
	const makers = { name: "Key makers", permissions: ["account.api_keys"] };
	makersId = (await owner.ok("roles.create", makers)).id;
	await owner.ok("roles.changeMembers", { roleId: makersId, add: [adaId], remove: [] });
	ada = await world.signIn("ada@example.com");
});

const settings = (extra = {}) => ({
	departmentId,
	name: "laptop",
	permissions: ["files.convert"],
	allowedRanges: [],
	days: 30,
	...extra,
});
const status = async (key: string) =>
	(
		await world.rest(`/api/v1/jobs?departmentId=${departmentId}`, {
			authorization: `Bearer ${key}`,
		})
	).status;

it("lets a person with the role make, change, replace and revoke a key", async () => {
	const made = await ada.ok("apiKeys.create", settings());
	expect(await status(made.key)).toBe(200);
	await ada.ok("apiKeys.update", { keyId: made.id, name: "desk" });

	const next = await ada.ok("apiKeys.regenerate", { keyId: made.id, days: 7 });
	expect(next).toMatchObject({ name: "desk", permissions: ["files.convert"] });
	expect(await status(made.key)).toBe(401);
	expect(await status(next.key)).toBe(200);

	await ada.ok("apiKeys.revoke", { keyId: next.id });
	expect(await status(next.key)).toBe(401);
	const listed = JSON.stringify((await ada.get("apiKeys.list")).data);
	expect(listed).not.toContain(next.key);
	expect(listed).not.toContain("keyHash");
});

it("refuses people whose roles do not allow it, and stops their keys with the role", async () => {
	const { key } = await ada.ok("apiKeys.create", settings());
	await owner.ok("roles.changeMembers", { roleId: makersId, add: [], remove: [adaId] });
	expect(await status(key)).toBe(401);

	const again = await world.signIn("ada@example.com");
	expect((await again.call("apiKeys.create", settings())).status).toBe(403);
});

it("lets an administrator stop a person from making or replacing keys", async () => {
	const { id: keyId, key } = await ada.ok("apiKeys.create", settings());
	const block = { userId: adaId, blocked: true, revokeExisting: false, reason };
	await owner.ok("apiKeys.block", block);

	expect((await ada.call("apiKeys.regenerate", { keyId, days: 7 })).status).toBe(403);
	expect((await ada.call("apiKeys.create", settings())).status).toBe(403);
	expect((await ada.get("account.me")).data.apiKeysBlocked).toBe(true);
	expect(await status(key)).toBe(200);

	await owner.ok("apiKeys.block", { ...block, revokeExisting: true });
	expect(await status(key)).toBe(401);
	await owner.ok("apiKeys.block", { ...block, blocked: false });
	await ada.ok("apiKeys.create", settings({ name: "new" }));
});

it("lets an administrator narrow and revoke a key, but never see or widen it", async () => {
	const permissions = ["files.convert", "files.view_department"];
	await owner.ok("departments.setOverride", {
		departmentId,
		target: { userId: adaId },
		allow: ["files.view_department"],
		deny: [],
	});
	const { id: keyId, key } = await ada.ok("apiKeys.create", settings({ permissions }));

	await owner.ok("apiKeys.update", { keyId, permissions: ["files.convert"] });
	expect((await owner.call("apiKeys.update", { keyId, permissions })).status).toBe(403);
	expect((await owner.call("apiKeys.regenerate", { keyId, days: 7 })).status).toBe(403);

	const shown = (await owner.get("apiKeys.ofPerson", { userId: adaId })).data;
	expect(shown).toMatchObject({ allowedByRoles: true, blocked: false, keys: [{ id: keyId }] });
	expect(JSON.stringify(shown)).not.toContain(key);
	await owner.ok("apiKeys.revoke", { keyId });
	expect(await status(key)).toBe(401);
});

it("hides a key from other people", async () => {
	const { id: keyId } = await ada.ok("apiKeys.create", settings());
	const bobId = await world.person("bob@example.com", "Key makers");
	await world.db.insert(departmentMembers).values({ departmentId, userId: bobId });
	const bob = await world.signIn("bob@example.com");

	expect((await bob.call("apiKeys.revoke", { keyId })).status).toBe(404);
	expect((await bob.call("apiKeys.update", { keyId, name: "mine" })).status).toBe(404);
	expect((await bob.get("apiKeys.ofPerson", { userId: adaId })).status).toBe(403);
});

it("never lets a key do more than its owner may at that moment", async () => {
	const { key } = await ada.ok("apiKeys.create", settings());
	await owner.ok("departments.setMember", { departmentId, userId: adaId, member: false });
	expect(await status(key)).toBe(403);

	await owner.ok("people.disable", { userId: adaId, reason });
	expect(await status(key)).toBe(401);
});

it("stops an administrator's key in a department they have left", async () => {
	const { id: administratorId } = (await owner.get("roles.list")).data.find(
		(role: { name: string }) => role.name === "Administrator",
	);
	await world.db.insert(userRoles).values({ userId: adaId, roleId: administratorId });
	const { key } = await ada.ok("apiKeys.create", settings());
	expect(await status(key)).toBe(200);

	await owner.ok("departments.setMember", { departmentId, userId: adaId, member: false });
	expect(await status(key)).toBe(403);
});

it("asks for a fresh code, and records which key was used", async () => {
	const { id, key } = await ada.ok("apiKeys.create", settings());
	await world.db.update(sessions).set({ emailCodeAt: new Date(0) });
	const reply = await ada.call("apiKeys.create", settings());
	expect(reply.error?.data.confirmationRequired).toBe(true);

	await world.rest(`/api/v1/jobs?departmentId=${departmentId}&everybody=true`, {
		authorization: `Bearer ${key}`,
	});
	const rows = await world.db.select().from(auditEvents).where(eq(auditEvents.apiKeyId, id));
	expect(rows).toMatchObject([{ actorId: adaId, result: "refused", serviceAccountId: null }]);
});

it("gives a role to several people at once, all or none", async () => {
	const bobId = await world.person("bob@example.com");
	const strangerId = crypto.randomUUID();
	const change = { roleId: makersId, add: [bobId, strangerId], remove: [] };
	expect((await owner.call("roles.changeMembers", change)).status).toBe(404);

	await owner.ok("roles.changeMembers", { ...change, add: [bobId], remove: [adaId] });
	const members = (await owner.get("roles.members", { roleId: makersId })).data;
	expect(members.map((person: { id: string }) => person.id)).toEqual([bobId]);

	const asBob = await world.signIn("bob@example.com");
	expect((await asBob.call("roles.changeMembers", change)).status).toBe(403);
});
