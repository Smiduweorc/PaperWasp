import { beforeEach, expect, it } from "vitest";
import { createApp } from "../../app";
import type { Database } from "../../db";
import { logger } from "../../lib/logger";
import { createTestDatabase } from "../../test/db";
import { MemoryStorage } from "../../test/storage";
import { clientAddress } from "../address";

let db: Database;

beforeEach(async () => {
	db = await createTestDatabase();
});

const statusOf = async (surface: "user" | "admin", path: string, webRoot?: string) => {
	const app = createApp({
		db,
		log: logger,
		mailer: { send: async () => {} },
		storage: new MemoryStorage(),
		surface,
		webRoot,
	});

	return (await app.handle(new Request(`http://localhost${path}`))).status;
};

it("shows the API description only to signed-in callers", async () => {
	expect(await statusOf("user", "/api/v1/openapi.json")).toBe(401);
});

it("has no admin procedures in the user app", async () => {
	expect(await statusOf("user", "/trpc/people.list")).toBe(404);
	expect(await statusOf("user", "/trpc/audit.list")).toBe(404);
	expect(await statusOf("user", "/trpc/jobs.list")).not.toBe(404);
});

it("has no conversions and no REST in the admin panel", async () => {
	expect(await statusOf("admin", "/trpc/jobs.list")).toBe(404);
	expect(await statusOf("admin", "/api/v1/account")).toBe(404);
	expect(await statusOf("admin", "/trpc/people.list")).not.toBe(404);
});

it("answers tRPC and REST itself when it also serves the web app", async () => {
	expect(await statusOf("user", "/trpc/account.me", "/web")).toBe(401);
	expect(await statusOf("admin", "/trpc/people.list", "/web")).toBe(401);
	expect(await statusOf("user", "/api/v1/account", "/web")).toBe(401);
	expect(await statusOf("user", "/api/v1/nothing", "/web")).toBe(404);
	expect(await statusOf("user", "/health", "/web")).toBe(200);
});

it("believes only the proxies it was told about", () => {
	const made = "6.6.6.6, 203.0.113.9, 10.0.0.2";

	expect(clientAddress(made, "10.0.0.1", 0)).toBe("10.0.0.1");
	expect(clientAddress(made, "10.0.0.1", 2)).toBe("203.0.113.9");
	expect(clientAddress(null, "10.0.0.1", 1)).toBeNull();
});
