import { beforeEach, expect, it } from "vitest";
import { files, jobs, taskAttempts, tasks } from "../../db/schema";
import { countUsage, measureStorage } from "../../dispatch/usage";
import { type Browser, World } from "../../test/world";

const at = (time: string) => new Date(`2026-03-10T${time}Z`);
const now = at("15:30:00");
let world: World;
let owner: Browser;
let adaId: string;
let departmentId: string;

async function converted(time: string, outcome: "completed" | "failed", waitMs = 2_000) {
	const finishedAt = at(time);
	const createdAt = new Date(finishedAt.getTime() - 60_000);
	const file = { departmentId, ownerId: adaId, status: "ready" as const, size: 1_000 };
	const [input] = await world.db
		.insert(files)
		.values({
			...file,
			kind: "input",
			name: "a.png",
			format: "png",
			storageKey: crypto.randomUUID(),
		})
		.returning();
	const [job] = await world.db
		.insert(jobs)
		.values({ departmentId, createdById: adaId, taskCount: 1, keepHours: 1, requestHash: "-" })
		.returning();
	const [task] = await world.db
		.insert(tasks)
		.values({
			jobId: job?.id ?? "",
			departmentId,
			inputFileId: input?.id ?? "",
			family: "image",
			queue: "convert.image",
			targetFormat: "webp",
			options: {},
			status: outcome,
			errorCode: outcome === "failed" ? "timeout" : null,
			createdAt,
			finishedAt,
		})
		.returning();
	await world.db.insert(taskAttempts).values({
		taskId: task?.id ?? "",
		departmentId,
		attempt: 1,
		workerId: "w",
		startedAt: new Date(createdAt.getTime() + waitMs),
		cpuMillis: 500,
	});
}

beforeEach(async () => {
	world = await World.create();
	await world.person("owner@example.com", "Owner");
	adaId = await world.person("ada@example.com");
	owner = (await world.signInFully("owner@example.com")).browser;
	departmentId = (await owner.ok("departments.create", { name: "Design" })).id;
});

const day = { from: "2026-03-10T00:00:00Z", to: "2026-03-11T00:00:00Z" };

it("counts each task once, however often it runs, and passes quiet hours", async () => {
	await converted("01:10:00", "completed");
	await converted("14:10:00", "failed", 20_000);
	let after: Date | undefined;
	for (let round = 0; round < 6; round++) {
		after = (await countUsage(world.db, { after, now }))?.countedTo;
	}
	await countUsage(world.db, { now });

	const summary = (await owner.get("usage.summary", { ...day, timeZone: "UTC" })).data;
	expect(summary.totals).toMatchObject({
		completed: 1,
		failed: 1,
		people: 1,
		inputBytes: 2_000,
		cpuMillis: 1_000,
		averageWaitMillis: 11_000,
		startedSoonShare: 0.5,
	});
	expect(summary.series).toHaveLength(24);
	expect(summary.series[14]).toMatchObject({ at: "2026-03-10T14:00:00Z", failed: 1 });
	expect(summary.errors).toEqual([{ code: "timeout", tasks: 1 }]);
	expect(summary.busyHours).toContainEqual({ weekday: 2, hour: 14, tasks: 1 });
});

it("puts days where the person looking has them", async () => {
	await converted("23:30:00", "completed");
	await countUsage(world.db, { now: at("23:59:00") });
	const week = { from: "2026-03-08T23:00:00Z", to: "2026-03-15T23:00:00Z" };
	const { series } = (await owner.get("usage.summary", { ...week, timeZone: "Europe/Berlin" }))
		.data;

	expect(series).toHaveLength(7);
	expect(series.find((one: { completed: number }) => one.completed === 1)?.at).toBe(
		"2026-03-10T23:00:00Z",
	);
});

it("ranks people and departments, with what they store", async () => {
	await converted("10:00:00", "completed");
	await countUsage(world.db, { now });
	await measureStorage(world.db);

	const callers = (await owner.get("usage.callers", { ...day, sort: "failed" })).data;
	expect(callers).toMatchObject([{ callerId: adaId, email: "ada@example.com", tasks: 1 }]);
	const all = (await owner.get("usage.departments", day)).data;
	expect(all).toMatchObject([{ name: "Design", tasks: 1, storedBytes: 1_000, storedFiles: 1 }]);
});

it("shows usage only to people who may see it", async () => {
	const ada = await world.signIn("ada@example.com");
	const query = { ...day, timeZone: "UTC" };

	expect((await ada.get("usage.summary", query)).status).toBe(403);
	expect((await ada.get("usage.summary", { ...query, departmentId })).status).toBe(403);
	expect((await ada.get("usage.departments", day)).status).toBe(403);
	expect((await owner.get("usage.summary", { ...query, timeZone: "Mars/Base" })).status).toBe(
		400,
	);
});
