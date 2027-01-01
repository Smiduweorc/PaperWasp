import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
	apiKeys,
	auditEvents,
	files,
	jobs,
	serviceAccounts,
	storageDays,
	taskAttempts,
	tasks,
	users,
} from "../../db/schema";
import { type Browser, World } from "../../test/world";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const ago = (ms: number) => new Date(Date.now() - ms);

let world: World;
let owner: Browser;
let ownerId: string;
let design: string;

beforeEach(async () => {
	world = await World.create();
	ownerId = await world.person("owner@example.com", "Owner");
	owner = (await world.signInFully("owner@example.com")).browser;
	design = (await owner.ok("departments.create", { name: "Design" })).id;
});

const attention = async (browser = owner) => (await browser.get("operation.attention")).data;

async function task(values: Partial<typeof tasks.$inferInsert> = {}) {
	const [input] = await world.db
		.insert(files)
		.values({
			departmentId: design,
			ownerId,
			kind: "input",
			status: "ready",
			name: "a.png",
			format: "png",
			size: 1,
			storageKey: crypto.randomUUID(),
		})
		.returning();
	const [job] = await world.db
		.insert(jobs)
		.values({
			departmentId: design,
			createdById: ownerId,
			taskCount: 1,
			keepHours: 1,
			requestHash: "-",
		})
		.returning();
	const [made] = await world.db
		.insert(tasks)
		.values({
			jobId: job?.id ?? "",
			departmentId: design,
			inputFileId: input?.id ?? "",
			family: "image",
			queue: "convert.image",
			targetFormat: "webp",
			options: {},
			...values,
		})
		.returning();

	return made?.id ?? "";
}

describe("what needs attention", () => {
	it("is nothing in a quiet installation", async () => {
		expect(await attention()).toEqual({
			queuesWithoutWorker: [],
			lostWorkers: [],
			infected: [],
			overdueSeconds: null,
			unsealedSeconds: null,
			nearlyFull: [],
			endingKeys: [],
		});
	});

	it("names a queue whose files nobody takes, and not one that is only busy", async () => {
		const old = { availableAt: ago(6 * MINUTE) };
		await task({ ...old, status: "queued" });
		await task({ ...old, status: "waiting" });
		await task({ ...old, status: "waiting", queue: "convert.data", family: "data" });
		await task({ ...old, status: "queued", queue: "convert.media", family: "media" });
		await task({
			status: "running",
			queue: "convert.media",
			family: "media",
			leaseExpiresAt: new Date(Date.now() + MINUTE),
		});

		expect((await attention()).queuesWithoutWorker).toMatchObject([
			{ queue: "convert.image", family: "image", waiting: 2 },
		]);

		await task({ status: "completed", finishedAt: ago(MINUTE) });
		expect((await attention()).queuesWithoutWorker).toEqual([]);
	});

	it("counts attempts whose worker vanished, above three in an hour", async () => {
		const taskId = await task({ status: "running" });
		const lose = (finishedAt: Date, times: number) =>
			world.db.insert(taskAttempts).values(
				Array.from({ length: times }, (_, attempt) => ({
					taskId,
					departmentId: design,
					attempt,
					workerId: "w",
					outcome: "lost" as const,
					finishedAt,
				})),
			);
		await lose(ago(MINUTE), 3);
		await lose(ago(2 * 60 * MINUTE), 5);
		expect((await attention()).lostWorkers).toEqual([]);

		await lose(ago(MINUTE), 1);
		expect((await attention()).lostWorkers).toEqual([{ family: "image", times: 4 }]);
	});

	it("shows a virus for a day, and files kept past their time", async () => {
		await task({ status: "failed", errorCode: "infected", finishedAt: ago(MINUTE) });
		await task({ status: "failed", errorCode: "infected", finishedAt: ago(2 * DAY) });
		await world.db.update(files).set({ expiresAt: ago(2 * 60 * MINUTE) });

		const found = await attention();
		expect(found.infected).toEqual([{ id: design, name: "Design", files: 1 }]);
		expect(found.overdueSeconds).toBeGreaterThan(7_000);
	});

	it("says that the trail is not sealed after 15 minutes", async () => {
		await world.db.insert(auditEvents).values({
			at: ago(20 * MINUTE),
			requestId: "r",
			action: "test",
			result: "allowed",
			detail: {},
		});

		expect((await attention()).unsealedSeconds).toBeGreaterThan(1_100);
	});

	it("warns at 90% of the storage limit", async () => {
		await owner.ok("settings.change", {
			set: { maxStoredBytes: 1_000 },
			reason: "Small",
		});
		const day = new Date().toISOString().slice(0, 10);
		const row = { day, departmentId: design, files: 1, bytes: 899 };
		await world.db.insert(storageDays).values(row);
		expect((await attention()).nearlyFull).toEqual([]);

		await world.db.update(storageDays).set({ bytes: 900 });
		expect((await attention()).nearlyFull).toEqual([
			{ id: design, name: "Design", bytes: 900, maxBytes: 1_000 },
		]);
	});
});

describe("keys that end soon", () => {
	const key = (values: object) =>
		world.db.insert(apiKeys).values({
			departmentId: design,
			name: "Key",
			prefix: "pw",
			keyHash: crypto.randomUUID(),
			permissions: [],
			allowedRanges: [],
			expiresAt: new Date(Date.now() + 3 * DAY),
			...values,
		} as typeof apiKeys.$inferInsert);

	it("leaves out keys that are over, far from it, or of somebody disabled", async () => {
		const ada = await world.person("ada@example.com");
		const gone = await world.person("gone@example.com");
		await world.db.update(users).set({ disabledAt: new Date() }).where(eq(users.id, gone));
		const [system] = await world.db
			.insert(serviceAccounts)
			.values({ departmentId: design, name: "ERP" } as typeof serviceAccounts.$inferInsert)
			.returning();
		await key({ userId: ada, name: "Ada's" });
		await key({ serviceAccountId: system?.id, name: "ERP key" });
		await key({ userId: ada, revokedAt: new Date() });
		await key({ userId: ada, expiresAt: ago(MINUTE) });
		await key({ userId: ada, expiresAt: new Date(Date.now() + 30 * DAY) });
		await key({ userId: gone });

		const { endingKeys } = await attention();
		expect(endingKeys.map(({ name }: { name: string }) => name).sort()).toEqual([
			"Ada's",
			"ERP key",
		]);
		expect(JSON.stringify(endingKeys)).not.toMatch(/hash|prefix/i);
	});

	it("shows each part only to those who may see it", async () => {
		await owner.ok("roles.create", { name: "Keys", permissions: ["api_keys.manage"] });
		await world.person("kim@example.com", "Keys");
		const kim = await world.signIn("kim@example.com", "admin");
		const ada = await world.person("ada@example.com");
		await key({ userId: ada });
		await task({ status: "failed", errorCode: "infected", finishedAt: ago(MINUTE) });
		await world.db.update(files).set({ expiresAt: ago(2 * 60 * MINUTE) });

		expect(await attention(kim)).toMatchObject({
			endingKeys: [{ userId: ada }],
			infected: [],
			overdueSeconds: null,
		});
	});
});
