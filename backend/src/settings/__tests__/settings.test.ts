import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { auditEvents, files, jobs, settingVersions, tasks } from "../../db/schema";
import { type Browser, World } from "../../test/world";
import { effectiveSettings } from "../settings";

const reason = "Requested in ticket 12";
const HOUR = 60 * 60_000;

let world: World;
let owner: Browser;
let departmentId: string;

beforeEach(async () => {
	world = await World.create();
	await world.person("owner@example.com", "Owner");
	owner = (await world.signInFully("owner@example.com")).browser;
	departmentId = (await owner.ok("departments.create", { name: "HR" })).id;
});

const change = (set: object, extra: object = {}) =>
	owner.call("settings.change", { set, reason, ...extra });
const inForce = () => effectiveSettings(world.db, departmentId);

async function memberWith(email: string, ...permissions: string[]) {
	const userId = await world.person(email);
	await owner.ok("departments.setMember", { departmentId, userId, member: true });
	await owner.ok("departments.setOverride", {
		departmentId,
		target: { userId },
		allow: permissions,
		deny: [],
	});

	return (await world.signInFully(email)).browser;
}

async function addFile(kind: "input" | "result", ageHours: number, expiresInHours: number | null) {
	const [file] = await world.db
		.insert(files)
		.values({
			departmentId,
			ownerId: crypto.randomUUID(),
			kind,
			status: "ready",
			name: "a.pdf",
			format: "pdf",
			size: 1,
			storageKey: crypto.randomUUID(),
			createdAt: new Date(Date.now() - ageHours * HOUR),
			expiresAt:
				expiresInHours === null ? null : new Date(Date.now() + expiresInHours * HOUR),
		})
		.returning();

	if (!file) throw new Error("Insert returned no row");

	return file.id;
}

describe("limits in force", () => {
	it("starts with the built-in ones", async () => {
		expect(await inForce()).toEqual({
			maxFileBytes: 10_737_418_240,
			maxStoredBytes: 1024 ** 4,
			maxWaitingTasks: 100_000,
			maxRunningTasks: 50,
			inputKeepHours: 24,
			resultKeepHours: 168,
			resultKeepHoursMin: 1,
			resultKeepHoursMax: 720,
			jobHistoryDays: 90,
			allowedTargets: null,
			allowedInputs: null,
			virusScan: true,
			scanPieceBytes: 268_435_456,
			patternScan: "large",
			acceptUnscannable: false,
			auditOnlineDays: 400,
			twoPersonApproval: "auto",
		});
	});

	it("takes the department's own over the organisation's", async () => {
		await change({ maxRunningTasks: 40, allowedTargets: ["pdf", "png"] });
		await change({ maxRunningTasks: 10, allowedTargets: ["png"] }, { departmentId });

		expect(await inForce()).toMatchObject({ maxRunningTasks: 10, allowedTargets: ["png"] });
	});

	it.each([
		{ maxRunningTasks: 51 },
		{ resultKeepHoursMax: 721 },
		{ jobHistoryDays: 91 },
		{ resultKeepHours: 800 },
		{ resultKeepHours: 10, resultKeepHoursMin: 20 },
		{ auditOnlineDays: 100 },
		{ virusScan: false },
		{ patternScan: "off" },
		{ acceptUnscannable: true },
		{ scanPieceBytes: 3_000_000_000 },
		{ twoPersonApproval: "off" },
		{ maxRunningTask: 1 },
	])("refuses a department %o", async (set) => {
		expect((await change(set, { departmentId })).status).toBe(400);
		expect(await world.db.select().from(settingVersions)).toEqual([]);
	});

	it("refuses a format the organisation does not allow", async () => {
		await change({ allowedTargets: ["pdf"] });

		expect((await change({ allowedTargets: ["pdf", "png"] }, { departmentId })).status).toBe(
			400,
		);
	});

	it("cuts a department when the organisation lowers its limits later", async () => {
		await change(
			{ maxRunningTasks: 30, resultKeepHours: 300, allowedTargets: ["pdf", "png"] },
			{ departmentId },
		);
		await change({
			maxRunningTasks: 20,
			resultKeepHours: 24,
			resultKeepHoursMax: 48,
			allowedTargets: ["png", "jpeg"],
		});

		expect(await inForce()).toMatchObject({
			maxRunningTasks: 20,
			resultKeepHours: 48,
			resultKeepHoursMax: 48,
			allowedTargets: ["png"],
		});
	});
});

describe("versions", () => {
	it("records old and new values, and restores", async () => {
		await change({ maxRunningTasks: 40 });
		await change({ maxRunningTasks: 30, jobHistoryDays: 100 });
		const [, first] = (await owner.get("settings.versions", {})).data;
		await owner.ok("settings.restore", { versionId: first.id, reason });

		const own = (await owner.get("settings.get", {})).data.own;
		expect(own).toEqual({ maxRunningTasks: 40 });
		expect((await owner.get("settings.versions", {})).data).toHaveLength(3);

		const trail = await world.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.action, "settings.changed"));
		expect(trail.map((event) => event.detail)).toEqual([
			{ from: { maxRunningTasks: 50 }, to: { maxRunningTasks: 40 }, reason },
			{
				from: { maxRunningTasks: 40, jobHistoryDays: 90 },
				to: { maxRunningTasks: 30, jobHistoryDays: 100 },
				reason,
			},
			{
				from: { maxRunningTasks: 30, jobHistoryDays: 100 },
				to: { maxRunningTasks: 40, jobHistoryDays: 90 },
				reason,
			},
		]);
	});

	it("needs a reason", async () => {
		const reply = await owner.call("settings.change", { set: { maxRunningTasks: 1 } });

		expect(reply.status).toBe(400);
	});
});

describe("who may change what", () => {
	it("keeps quotas from the person who sets a department's retention", async () => {
		const mia = await memberWith("mia@example.com", "department.retention");
		const ask = async (set: object, department = departmentId) =>
			(await mia.call("settings.change", { departmentId: department, set, reason })).status;
		const other = (await owner.ok("departments.create", { name: "IT" })).id;

		expect(await ask({ resultKeepHours: 200 })).toBe(200);
		expect(await ask({ maxRunningTasks: 5 })).toBe(403);
		expect(await ask({ resultKeepHours: 200, maxRunningTasks: 5 })).toBe(403);
		expect(await ask({ resultKeepHours: 200 }, other)).toBe(403);
		expect(
			(await mia.call("settings.change", { set: { maxRunningTasks: 5 }, reason })).status,
		).toBe(403);
	});

	it("shows a department's limits to its members only", async () => {
		const mia = await memberWith("mia@example.com");
		await world.person("bob@example.com");
		const bob = await world.signIn("bob@example.com");

		expect((await mia.get("settings.get", { departmentId })).status).toBe(200);
		expect((await bob.get("settings.get", { departmentId })).status).toBe(403);
		expect((await bob.get("settings.versions", { departmentId })).status).toBe(403);
	});
});

it("counts the files a shorter time would delete", async () => {
	const usedLately = await addFile("input", 50, 20);
	await addFile("input", 15, 20);
	await addFile("input", 15, null);
	await addFile("result", 30, 100);
	await addFile("result", 5, 100);
	await addFile("result", 30, -1);
	const [job] = await world.db
		.insert(jobs)
		.values({
			departmentId,
			createdById: crypto.randomUUID(),
			taskCount: 1,
			keepHours: 1,
			requestHash: "x",
			status: "completed",
			finishedAt: new Date(Date.now() - 2 * HOUR),
		})
		.returning();
	await world.db.insert(tasks).values({
		jobId: job?.id ?? "",
		departmentId,
		inputFileId: usedLately,
		family: "document",
		queue: "convert.document",
		targetFormat: "txt",
		options: {},
	});
	const preview = async (set: object, extra = {}) =>
		(await owner.get("settings.preview", { set, ...extra })).data;

	expect(await preview({ inputKeepHours: 10 })).toEqual({ filesDeleted: 1 });
	expect(await preview({ inputKeepHours: 1 }, { departmentId })).toEqual({ filesDeleted: 2 });
	expect(await preview({ resultKeepHours: 10, resultKeepHoursMax: 24 })).toEqual({
		filesDeleted: 1,
	});
	expect(await preview({ maxRunningTasks: 1 })).toEqual({ filesDeleted: 0 });
});
