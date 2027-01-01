import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { auditEvents, deliveries, departmentMembers, webhookEndpoints } from "../../db/schema";
import { decrypt } from "../../lib/secrets";
import { checkResponse } from "../../openapi/responseCheck";
import { type Browser, World } from "../../test/world";

const URL = "https://hooks.example.com/in/9f8e7d6c5b4a";
const DISCORD = "https://discord.com/api/webhooks/123456789012345678/abc-DEF_123";

let world: World;
let owner: Browser;
let finance: string;
let hr: string;
/** Manages webhooks in Finance only. */
let mia: Browser;
let miaId: string;

beforeEach(async () => {
	world = await World.create();
	await world.person("owner@example.com", "Owner");
	owner = (await world.signInFully("owner@example.com")).browser;
	finance = (await owner.ok("departments.create", { name: "Finance" })).id;
	hr = (await owner.ok("departments.create", { name: "HR" })).id;
	await owner.ok("roles.create", { name: "Hooks", permissions: ["department.webhooks"] });
	miaId = await world.person("mia@example.com", "Hooks");
	await world.db.insert(departmentMembers).values({ departmentId: finance, userId: miaId });
	mia = await world.signIn("mia@example.com");
});

const input = (extra: object = {}) => ({
	departmentId: finance,
	kind: "webhook",
	name: "ERP",
	url: URL,
	events: ["job.completed"],
	...extra,
});
const row = async (id: string) => {
	const [found] = await world.db
		.select()
		.from(webhookEndpoints)
		.where(eq(webhookEndpoints.id, id));

	return found;
};
const audits = async () =>
	(await world.db.select().from(auditEvents)).filter(({ action }) =>
		action.startsWith("webhook."),
	);

/** A REST call with the browser's cookies, held against the OpenAPI description. */
async function rest(browser: Browser, method: string, path: string, body?: object) {
	const request = new Request(`http://localhost/api/v1/webhook-endpoints${path}`, {
		method,
		headers: {
			cookie: [...browser.cookies].map(([name, value]) => `${name}=${value}`).join("; "),
			"x-csrf-token": browser.cookies.get("csrf_token") ?? "",
			...(body && { "content-type": "application/json" }),
		},
		...(body && { body: JSON.stringify(body) }),
	});
	const response = await world.app.handle(request);
	await checkResponse(request, response.clone());

	// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever the server sent.
	return { status: response.status, data: (await response.json()) as any };
}

describe("an endpoint", () => {
	it("tells operators which department has one that fails", async () => {
		await mia.ok("webhooks.create", input());
		const { id } = await mia.ok("webhooks.create", input());
		await world.db
			.update(webhookEndpoints)
			.set({ failingSince: new Date() })
			.where(eq(webhookEndpoints.id, id));

		expect((await owner.get("operation.overview")).data).toMatchObject({
			failingEndpoints: 1,
			failingDepartments: [{ id: finance, name: "Finance" }],
		});
	});

	it("shows its secret once and keeps it and the address encrypted", async () => {
		const created = await mia.ok("webhooks.create", input());

		expect(created.secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
		expect(created).toMatchObject({ host: "hooks.example.com", includeFileNames: false });

		const { data: listed } = await mia.get("webhooks.list", { departmentId: finance });
		expect(listed).toHaveLength(1);
		expect(JSON.stringify(listed)).not.toMatch(/whsec_|9f8e7d6c5b4a|encrypted/);

		const stored = await row(created.id);
		expect(JSON.stringify(stored)).not.toMatch(/whsec_|9f8e7d6c5b4a/);
		expect(decrypt(stored?.encryptedUrl ?? "", created.id)).toBe(URL);
		expect(decrypt(stored?.encryptedSecret ?? "", created.id)).toBe(created.secret);
	});

	it("can be changed, rotated, switched off and on, and deleted, each with an audit event", async () => {
		const { id, secret } = await mia.ok("webhooks.create", input());
		await mia.ok("webhooks.update", { id, url: "https://new.example.com/other-token-55" });
		const rotated = await mia.ok("webhooks.rotateSecret", { id });
		await mia.ok("webhooks.disable", { id });
		expect((await row(id))?.disabledAt).toBeInstanceOf(Date);
		await mia.ok("webhooks.enable", { id });
		await mia.ok("webhooks.enable", { id });
		expect(await row(id)).toMatchObject({ disabledAt: null, name: "ERP" });
		await mia.ok("webhooks.delete", { id });
		expect(await row(id)).toBeUndefined();

		expect(rotated.secret).not.toBe(secret);
		const written = await audits();
		expect(written.map(({ action }) => action)).toEqual([
			"webhook.created",
			"webhook.changed",
			"webhook.secret_rotated",
			"webhook.disabled",
			"webhook.enabled",
			"webhook.deleted",
		]);
		for (const event of written) {
			expect(event).toMatchObject({ actorId: miaId, targetId: id, departmentId: finance });
		}
		expect(JSON.stringify(written.map(({ detail }) => detail))).not.toMatch(
			/whsec_|9f8e7d6c5b4a|other-token/,
		);
	});

	it.each([
		["http", { url: "http://hooks.example.com/x" }],
		["no address at all", { url: "hooks" }],
		["a password in it", { url: "https://me:pw@hooks.example.com/x" }],
		[
			"another host for Discord",
			{ kind: "discord", url: "https://discord.com.evil.example/api/webhooks/1/a" },
		],
		["another Discord path", { kind: "discord", url: "https://discord.com/api/v10/users/@me" }],
		["an unknown event", { events: ["job.started"] }],
		["no events", { events: [] }],
	])("refuses %s, without repeating the address", async (_name, extra) => {
		const reply = await mia.call("webhooks.create", input(extra));

		expect(reply.status).toBe(400);
		if ("url" in extra) expect(reply.error?.message).not.toContain(extra.url as string);
	});

	it("for Discord has no secret", async () => {
		const created = await mia.ok("webhooks.create", input({ kind: "discord", url: DISCORD }));

		expect(created.secret).toBeNull();
		expect((await mia.call("webhooks.rotateSecret", { id: created.id })).status).toBe(400);
	});

	it("is one of 20 at most", async () => {
		for (let made = 0; made < 20; made++) await mia.ok("webhooks.create", input());

		expect((await mia.call("webhooks.create", input())).status).toBe(409);
	});
});

describe("another department", () => {
	it("cannot see or change an endpoint, and trying is recorded", async () => {
		const { id } = await owner.ok("webhooks.create", input({ departmentId: hr }));
		const before = await row(id);
		const calls: [string, object, string?][] = [
			["webhooks.list", { departmentId: hr }, "GET"],
			["webhooks.create", input({ departmentId: hr })],
			["webhooks.update", { id, name: "Mine" }],
			["webhooks.rotateSecret", { id }],
			["webhooks.enable", { id }],
			["webhooks.disable", { id }],
			["webhooks.delete", { id }],
			["webhooks.sendTest", { id }],
			["webhooks.deliveries", { id }, "GET"],
			["webhooks.redeliver", { id, deliveryId: id }],
		];

		for (const [procedure, body, method] of calls) {
			expect((await mia.call(procedure, body, method)).status, procedure).toBe(403);
		}

		expect(await row(id)).toEqual(before);
		const refused = await world.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.action, "department.webhooks"));
		expect(refused).toHaveLength(calls.length);
	});

	it("cannot reach a delivery through an endpoint of its own", async () => {
		const theirs = await owner.ok("webhooks.create", input({ departmentId: hr }));
		const { deliveryId } = await owner.ok("webhooks.sendTest", { id: theirs.id });
		const mine = await mia.ok("webhooks.create", input());

		expect((await mia.call("webhooks.redeliver", { id: mine.id, deliveryId })).status).toBe(
			404,
		);
		expect(
			(await mia.get("webhooks.deliveries", { id: mine.id, cursor: deliveryId })).status,
		).toBe(400);
	});

	it("is closed to members without the permission", async () => {
		const bobId = await world.person("bob@example.com");
		await world.db.insert(departmentMembers).values({ departmentId: finance, userId: bobId });
		const bob = await world.signIn("bob@example.com");

		expect((await bob.get("webhooks.list", { departmentId: finance })).status).toBe(403);
	});
});

describe("deliveries", () => {
	it("are listed in pages, and by status", async () => {
		const { id } = await mia.ok("webhooks.create", input());
		const { deliveryId } = await mia.ok("webhooks.sendTest", { id });
		const [first] = await world.db.select().from(deliveries);
		if (!first) throw new Error("No delivery");
		const { eventId, endpointId, departmentId } = first;
		await world.db.insert(deliveries).values(
			// The same moment for all, so that only the id orders them.
			Array.from({ length: 4 }, () => ({
				eventId,
				endpointId,
				departmentId,
				status: "delivered" as const,
				createdAt: new Date("2030-01-01T00:00:00.000Z"),
			})),
		);

		const page = async (cursor?: string) =>
			(await mia.get("webhooks.deliveries", { id, limit: 2, ...(cursor && { cursor }) }))
				.data;
		const pages = [await page()];
		for (let turn = 0; turn < 3; turn++) pages.push(await page(pages.at(-1)?.at(-1)?.id));
		const ids = pages.flat().map((delivery: { id: string }) => delivery.id);

		expect(pages.map((rows) => rows.length)).toEqual([2, 2, 1, 0]);
		expect(new Set(ids).size).toBe(5);
		expect(ids.at(-1)).toBe(deliveryId);
		expect(
			(await mia.get("webhooks.deliveries", { id, status: "waiting" })).data,
		).toMatchObject([{ id: deliveryId, eventType: "webhook.test", jobId: null, attempts: 0 }]);
	});

	it("can be sent again once finished, as the same event", async () => {
		const { id } = await mia.ok("webhooks.create", input());
		const { deliveryId } = await mia.ok("webhooks.sendTest", { id });
		expect((await mia.call("webhooks.sendTest", { id })).status).toBe(409);
		expect((await mia.call("webhooks.redeliver", { id, deliveryId })).status).toBe(409);

		await world.db.update(deliveries).set({ status: "failed" });
		const again = await mia.ok("webhooks.redeliver", { id, deliveryId });
		const rows = await world.db.select().from(deliveries);

		expect(rows).toHaveLength(2);
		expect(new Set(rows.map(({ eventId }) => eventId)).size).toBe(1);
		expect(rows.find((found) => found.id === again.deliveryId)?.status).toBe("waiting");

		await world.db.update(deliveries).set({ status: "failed" });
		await mia.ok("webhooks.disable", { id });
		expect((await mia.call("webhooks.redeliver", { id, deliveryId })).status).toBe(409);
	});
});

describe("the REST twins", () => {
	it("do the same, and answer as described", async () => {
		const { data: made } = await rest(mia, "POST", "", input());
		const at = `/${made.id}`;

		for (const [method, path, body, status] of [
			["GET", `?departmentId=${finance}`, undefined, 200],
			["PATCH", at, { name: "Books" }, 200],
			["PATCH", at, { events: ["nope"] }, 400],
			["POST", `${at}/rotate-secret`, undefined, 200],
			["POST", `${at}/disable`, undefined, 200],
			["POST", `${at}/test`, undefined, 409],
			["POST", `${at}/enable`, undefined, 200],
			["POST", `${at}/test`, undefined, 200],
			["GET", `${at}/deliveries?limit=1&status=waiting`, undefined, 200],
			["GET", `${at}/deliveries?limit=101`, undefined, 400],
			["GET", `?departmentId=${hr}`, undefined, 403],
		] as const) {
			expect((await rest(mia, method, path, body)).status, `${method} ${path}`).toBe(status);
		}

		expect((await row(made.id))?.name).toBe("Books");
		const { data: listed } = await rest(mia, "GET", `${at}/deliveries?limit=1`);
		await world.db.update(deliveries).set({ status: "failed" });
		const redeliver = `${at}/deliveries/${listed[0].id}/redeliver`;
		expect((await rest(mia, "POST", redeliver)).status).toBe(200);
		expect((await rest(mia, "DELETE", at)).status).toBe(200);
		expect((await rest(mia, "DELETE", at)).status).toBe(404);
	});
});
