import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
	apiKeys,
	departmentMembers,
	events,
	files,
	roles,
	settingVersions,
	tasks,
	userRoles,
} from "../../db/schema";
import { expireFiles, overdueSeconds } from "../../dispatch/expire";
import { releaseTasks } from "../../dispatch/release";
import { buryTask, repairTasks, resendLost } from "../../dispatch/repair";
import { createGateway } from "../../gateway/app";
import { logger } from "../../lib/logger";
import { type Browser, World } from "../../test/world";

const PNG = Uint8Array.from([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1,
	0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae,
	0x42, 0x60, 0x82,
]);

interface Message {
	taskId: string;
	attempt: number;
	token: string;
}

let world: World;
let owner: Browser;
let ada: Browser;
let adaId: string;
let departmentId: string;
let sent: Message[];
let gateway: ReturnType<typeof createGateway>;

async function department(name: string, ...userIds: string[]): Promise<string> {
	const { id } = await owner.ok("departments.create", { name });
	for (const userId of userIds) {
		await owner.ok("departments.setMember", { departmentId: id, userId, member: true });
	}

	return id;
}

beforeEach(async () => {
	world = await World.create();
	await world.person("owner@example.com", "Owner");
	adaId = await world.person("ada@example.com");
	owner = (await world.signInFully("owner@example.com")).browser;
	departmentId = await department("Design", adaId);
	ada = await world.signIn("ada@example.com");
	sent = [];
	gateway = createGateway({
		db: world.db,
		log: logger,
		storage: world.storage,
		announce: () => {},
	});
});

async function upload(browser = ada, name = "logo.png", body = PNG, into = departmentId) {
	const { id } = await browser.ok("files.createUpload", {
		departmentId: into,
		name,
		size: body.length,
	});
	world.storage.putLatest(body);
	await browser.ok("files.completeUpload", { id, parts: [{ number: 1, etag: "x" }] });

	return id as string;
}

/** As if it had been converted once. */
async function scannedUpload() {
	const id = await upload();
	await world.db.update(files).set({ scannedAt: new Date() }).where(eq(files.id, id));

	return id;
}

const newJob = (fileIds: string[], extra = {}) => ({
	departmentId,
	tasks: fileIds.map((fileId) => ({ fileId, to: "webp" })),
	...extra,
});

const release = (
	window = 50,
	publish = async (_: string, m: object) => void sent.push(m as Message),
) => releaseTasks(world.db, publish, logger, "convert.image", window);

async function worker(message: Message, action: string, body: object, token = message.token) {
	const response = await gateway.handle(
		new Request(`http://gateway/tasks/${message.taskId}/${action}`, {
			method: "POST",
			headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
			body: JSON.stringify(body),
		}),
	);

	// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever the server sent.
	return { status: response.status, data: (await response.json()) as any };
}

const claim = (message: Message) =>
	worker(message, "claim", { workerId: "w1", attempt: message.attempt });

async function convert(message: Message) {
	const { lease } = (await claim(message)).data;
	await worker(message, "output", { lease, size: 4 });
	world.storage.putLatest(new Uint8Array(4));

	return worker(message, "finish", {
		lease,
		outcome: "completed",
		scan: "Test 1",
		parts: [{ number: 1, etag: "x" }],
		cpuMillis: 5,
	});
}

const statusOf = async (id: string) => (await ada.get("jobs.byId", { id })).data.status;
const next = () => {
	const message = sent.shift();
	if (!message) throw new Error("Nothing was sent");

	return message;
};

describe("uploads", () => {
	it("refuses content that is not what the name says, and deletes it", async () => {
		const { id } = await ada.ok("files.createUpload", {
			departmentId,
			name: "report.pdf",
			size: PNG.length,
		});
		world.storage.putLatest(PNG);
		const reply = await ada.call("files.completeUpload", {
			id,
			parts: [{ number: 1, etag: "x" }],
		});

		expect(reply.error?.message).toContain("name says PDF");
		expect(world.storage.objects.size).toBe(0);
	});

	it("hides a file from everybody else, also from an owner without the reason", async () => {
		const id = await scannedUpload();

		expect((await owner.call("files.download", { id })).status).toBe(404);
		expect((await ada.ok("files.download", { id })).url).toContain("public.test");
	});

	it("says which originals can be downloaded already", async () => {
		await scannedUpload();
		await upload();
		const scanned = async () =>
			(await ada.get("files.list", { departmentId })).data.map(
				(file: { isScanned: boolean }) => file.isScanned,
			);

		expect(await scanned()).toEqual([false, true]);
		await owner.ok("settings.change", { set: { virusScan: false }, reason: "Test" });
		expect(await scanned()).toEqual([true, true]);
	});

	it("takes a file away the moment its owner deletes it", async () => {
		const id = await upload();
		await ada.ok("files.delete", { id });
		// The alert and the Overview would report files that are late by years.
		expect(await overdueSeconds(world.db)).toBeLessThan(60);

		expect((await ada.call("files.download", { id })).status).toBe(404);
		expect((await ada.get("files.list", { departmentId })).data).toEqual([]);
		expect(await expireFiles(world.db, world.storage, logger)).toBe(1);
		expect(world.storage.objects.size).toBe(0);
	});

	it("tries again when storage was down during deletion", async () => {
		await ada.ok("files.delete", { id: await upload() });
		world.storage.broken = true;
		expect(await expireFiles(world.db, world.storage, logger)).toBe(0);
		world.storage.broken = false;
		await world.db.update(files).set({ deleteAgainAt: new Date(0) });
		expect(await expireFiles(world.db, world.storage, logger)).toBe(1);
	});
});

describe("jobs", () => {
	it("goes from upload to result", async () => {
		const fileId = await upload();
		const job = await ada.ok("jobs.create", newJob([fileId]));
		expect((await ada.call("files.delete", { id: fileId })).status).toBe(409);
		await release();
		expect((await convert(next())).status).toBe(200);

		expect(await statusOf(job.id)).toBe("completed");
		const [task] = (await ada.get("jobs.tasks", { id: job.id })).data;
		const { url } = await ada.ok("files.download", { id: task.resultFileId });
		expect(url).toContain("logo.webp");
		const types = (await world.db.select().from(events)).map((event) => event.type);
		expect(types.sort()).toEqual(["job.completed", "task.completed"]);
	});

	it("gives the first job again for a repeated Idempotency-Key", async () => {
		const fileId = await upload();
		const request = newJob([fileId], { idempotencyKey: "k1" });
		const first = await ada.ok("jobs.create", request);
		expect((await ada.ok("jobs.create", request)).id).toBe(first.id);

		const other = await ada.call("jobs.create", { ...request, keepHours: 2 });
		expect(other.status).toBe(409);
	});

	it("refuses another person's file and a target that is not on offer", async () => {
		const bobId = await world.person("bob@example.com");
		await owner.ok("departments.setMember", { departmentId, userId: bobId, member: true });
		const bob = await world.signIn("bob@example.com");
		const fileId = await upload();

		expect((await bob.call("jobs.create", newJob([fileId]))).status).toBe(400);
		const wrong = { departmentId, tasks: [{ fileId, to: "mp4" }] };
		expect((await ada.call("jobs.create", wrong)).status).toBe(400);
	});

	it("stops a running task at its next heartbeat, and keeps no result", async () => {
		const job = await ada.ok("jobs.create", newJob([await upload()]));
		await release();
		const message = next();
		const { lease } = (await claim(message)).data;
		await ada.ok("jobs.cancel", { id: job.id });

		expect((await worker(message, "heartbeat", { lease, progress: 5 })).data.cancel).toBe(true);
		await worker(message, "finish", { lease, outcome: "failed", cpuMillis: 1 });
		expect(await statusOf(job.id)).toBe("cancelled");
		expect((await ada.call("jobs.cancel", { id: job.id })).status).toBe(409);
	});
});

describe("workers", () => {
	const started = async () => {
		const job = await ada.ok("jobs.create", newJob([await upload()]));
		await release();

		return { job, message: next() };
	};

	it("refuses a wrong token and an old lease", async () => {
		const { message } = await started();
		expect(
			(await worker(message, "claim", { workerId: "x", attempt: 1 }, "wrong")).status,
		).toBe(401);

		const old = (await claim(message)).data.lease;
		const fresh = (await claim(message)).data.lease;
		expect((await worker(message, "output", { lease: old, size: 4 })).status).toBe(409);
		expect((await worker(message, "output", { lease: fresh, size: 4 })).status).toBe(200);
	});

	it("counts a result once when the worker repeats its last call", async () => {
		const { job, message } = await started();
		const { lease } = (await claim(message)).data;
		await worker(message, "output", { lease, size: 4 });
		world.storage.putLatest(new Uint8Array(4));
		const finish = {
			lease,
			outcome: "completed",
			scan: "Test 1",
			parts: [{ number: 1, etag: "x" }],
			cpuMillis: 5,
		};

		expect((await worker(message, "finish", finish)).status).toBe(200);
		expect((await worker(message, "finish", finish)).status).toBe(200);
		expect((await ada.get("jobs.byId", { id: job.id })).data.completedCount).toBe(1);
	});

	it("tries three times, then gives up; an operator can start over", async () => {
		const { job } = await started();
		await world.db.update(tasks).set({ status: "waiting" });

		for (let attempt = 0; attempt < 3; attempt++) {
			await world.db.update(tasks).set({ availableAt: new Date(0) });
			await release();
			const message = next();
			const { lease } = (await claim(message)).data;
			await worker(message, "finish", {
				lease,
				outcome: "failed",
				errorCode: "timeout",
				cpuMillis: 1,
			});
		}

		expect(await statusOf(job.id)).toBe("failed");
		const [task] = await world.db.select().from(tasks);
		await owner.ok("operation.retry", { id: task?.id, reason: "converter fixed" });
		await release();
		await convert(next());
		expect(await statusOf(job.id)).toBe("completed");
	});

	it("does not retry a broken file", async () => {
		const { job, message } = await started();
		const { lease } = (await claim(message)).data;
		await worker(message, "finish", {
			lease,
			outcome: "invalid",
			errorCode: "invalid_input",
			cpuMillis: 1,
		});

		expect(await statusOf(job.id)).toBe("failed");
	});

	it("ends every other task on a file that was found infected", async () => {
		const fileId = await upload();
		await ada.ok("jobs.create", newJob([fileId]));
		const second = await ada.ok("jobs.create", newJob([fileId]));
		await release();
		const message = next();
		const { lease } = (await claim(message)).data;
		await worker(message, "finish", {
			lease,
			outcome: "infected",
			errorCode: "infected",
			cpuMillis: 1,
		});

		expect((await ada.call("files.download", { id: fileId })).status).toBe(404);
		expect((await claim(next())).status).toBe(409);
		expect(await statusOf(second.id)).toBe("failed");
	});
});

describe("Dispatcher", () => {
	it("takes turns between departments, and stays inside the window", async () => {
		const other = await department("Sales", adaId);
		await ada.ok("jobs.create", newJob(await Promise.all([1, 2, 3, 4].map(() => upload()))));
		const late = await upload(ada, "late.png", PNG, other);
		await ada.ok("jobs.create", {
			departmentId: other,
			tasks: [{ fileId: late, to: "webp" }],
		});

		expect(await release(2)).toBe(2);
		const queued = await world.db.select().from(tasks).where(eq(tasks.status, "queued"));
		expect(new Set(queued.map((task) => task.departmentId)).size).toBe(2);
		expect(await release(2)).toBe(0);
	});

	it("keeps a department inside its running limit", async () => {
		await ada.ok("jobs.create", newJob(await Promise.all([1, 2, 3].map(() => upload()))));
		await world.db.insert(settingVersions).values({
			departmentId,
			values: { maxRunningTasks: 2 },
			reason: "test",
			changedById: adaId,
		});

		expect(await release()).toBe(2);
		expect(await release()).toBe(0);
	});

	it("loses nothing when RabbitMQ is down", async () => {
		await ada.ok("jobs.create", newJob([await upload()]));
		const down = async () => {
			throw new Error("Connection closed");
		};

		expect(await release(50, down)).toBe(0);
		expect(await release()).toBe(1);
	});

	it("releases nothing while the converter is paused", async () => {
		await ada.ok("jobs.create", newJob([await upload()]));
		await owner.ok("operation.pause", { family: "image", reason: "bad update" });
		expect(await release()).toBe(0);
		await owner.ok("operation.resume", { family: "image", reason: "rolled back" });
		expect(await release()).toBe(1);
	});

	it("sends a lost message again and voids the old one", async () => {
		await ada.ok("jobs.create", newJob([await upload()]));
		await release();
		const lost = next();
		await world.db.update(tasks).set({ queuedAt: new Date(0) });

		expect(await repairTasks(world.db)).toBe(1);
		await release();
		expect((await claim(lost)).status).toBe(401);
		expect((await claim(next())).status).toBe(200);
	});

	it("sends again after a minute what RabbitMQ no longer has", async () => {
		await ada.ok("jobs.create", newJob([await upload(), await upload()]));
		await release(2);
		const [lost] = sent.splice(0) as [Message, Message];
		const ready = (messages: number) =>
			resendLost(world.db, new Map([["convert.image", messages]]));
		expect(await ready(0)).toBe(0);

		await world.db.update(tasks).set({ queuedAt: new Date(Date.now() - 61_000) });
		expect(await ready(2)).toBe(0);
		expect(await ready(1)).toBe(2);
		expect(await release(2)).toBe(2);
		expect((await claim(lost)).status).toBe(401);
		expect((await claim(next())).status).toBe(200);
	});

	it("takes a task back from a silent worker", async () => {
		await ada.ok("jobs.create", newJob([await upload()]));
		await release();
		await claim(next());
		await world.db.update(tasks).set({ leaseExpiresAt: new Date(0) });

		expect(await repairTasks(world.db)).toBe(1);
		expect((await world.db.select().from(tasks))[0]?.status).toBe("waiting");
	});

	it("fails a task whose message was given back too often", async () => {
		const job = await ada.ok("jobs.create", newJob([await upload()]));
		await release();
		await buryTask(world.db, next());

		expect(await statusOf(job.id)).toBe("failed");
	});
});

describe("API keys", () => {
	const rest = (path: string, key: string, init: RequestInit = {}) =>
		world.app.handle(
			new Request(`http://localhost/api/v1${path}`, {
				...init,
				headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
			}),
		);

	async function newKey(extra = {}) {
		const account = await owner.ok("serviceAccounts.create", { departmentId, name: "builder" });
		const key = await owner.ok("serviceAccounts.createKey", {
			serviceAccountId: account.id,
			name: "ci",
			permissions: ["files.convert"],
			allowedRanges: [],
			days: 30,
			...extra,
		});

		return { account, key };
	}

	it("converts over REST, and stops with the key", async () => {
		const { key } = await newKey();
		const body = JSON.stringify({ departmentId, name: "a.png", size: PNG.length });
		const created = await rest("/uploads", key.key, { method: "POST", body });
		expect(created.status).toBe(201);

		const [row] = await world.db.select().from(apiKeys);
		expect(row?.keyHash).not.toContain(key.key);
		const listed = await owner.get("serviceAccounts.list", { departmentId });
		expect(JSON.stringify(listed.data)).not.toContain(key.key);

		await owner.ok("apiKeys.revoke", { keyId: key.id });
		expect((await rest("/uploads", key.key, { method: "POST", body })).status).toBe(401);
	});

	it("stays in its department and inside its permissions", async () => {
		const { key } = await newKey();
		const other = await department("Sales");
		const call = (query: string) => rest(`/jobs?${query}`, key.key).then((r) => r.status);

		expect(await call(`departmentId=${departmentId}`)).toBe(200);
		expect(await call(`departmentId=${other}`)).toBe(403);
		expect(await call(`departmentId=${departmentId}&everybody=true`)).toBe(403);
	});

	it("refuses a key from an address it is not for", async () => {
		const { key } = await newKey({ allowedRanges: ["10.1.0.0/16"] });

		expect((await rest(`/jobs?departmentId=${departmentId}`, key.key)).status).toBe(401);
	});

	it("cannot open other people's files or manage anything", async () => {
		const { account } = await newKey();
		const reply = await owner.call("serviceAccounts.createKey", {
			serviceAccountId: account.id,
			name: "too strong",
			permissions: ["files.open_others"],
			allowedRanges: [],
			days: 30,
		});

		expect(reply.status).toBe(400);
	});
});

describe("other people's files", () => {
	/** Administrators do not have this right. It takes a role that says so. */
	async function letReview(userId: string) {
		const [role] = await world.db
			.insert(roles)
			.values({ name: "File reviewer", position: 5, permissions: ["files.open_others"] })
			.returning();
		await world.db.insert(userRoles).values({ userId, roleId: role?.id ?? "" });
	}

	it("opens one only as a member, with a reason, and tells its owner", async () => {
		const id = await scannedUpload();
		const ownerId = (await owner.get("account.me")).data.id;
		const request = { id, reason: "legal request 12" };

		expect((await owner.call("files.openOthers", request)).status).toBe(404);

		await world.db.insert(departmentMembers).values({ departmentId, userId: ownerId });
		expect((await owner.call("files.openOthers", request)).status).toBe(403);
		await letReview(ownerId);
		expect((await ada.call("files.openOthers", request)).status).toBe(403);
		expect((await owner.ok("files.openOthers", request)).url).toContain("logo.png");
		expect(world.mails.at(-1)).toMatchObject({ to: "ada@example.com" });
	});

	it("waits for a second administrator when there is one", async () => {
		await world.person("second@example.com", "Owner");
		const { browser: second } = await world.signInFully("second@example.com");
		const ownerId = (await owner.get("account.me")).data.id;
		await second.ok("departments.setMember", { departmentId, userId: ownerId, member: true });
		await letReview(ownerId);
		const request = { id: await scannedUpload(), reason: "legal request 12" };
		const asked = await owner.ok("files.openOthers", request);

		expect(asked).toMatchObject({ pending: true });
		await second.ok("approvals.approve", { approvalId: asked.approvalId });
		expect((await owner.ok("files.openOthers", request)).url).toContain("logo.png");
	});
});

it("takes a large film, and says at once that a document is too large to scan", async () => {
	const size = 3 * 1024 ** 3;
	await ada.ok("files.createUpload", { departmentId, name: "film.mp4", size });
	const refused = await ada.call("files.createUpload", { departmentId, name: "a.pdf", size });
	expect(refused.error?.message).toContain("at most 2000 MiB");

	const settings = { set: { acceptUnscannable: true }, reason: "Scanned archives of 1990" };
	await owner.ok("settings.change", settings);
	await ada.ok("files.createUpload", { departmentId, name: "a.pdf", size });
});

it("tells the worker how to scan, and accepts no verdict only when scanning is off", async () => {
	await owner.ok("settings.change", {
		set: { scanPieceBytes: 64 * 1024 ** 2, patternScan: "all" },
		reason: "Little memory",
	});
	await ada.ok("jobs.create", newJob([await upload(), await upload()]));
	await release();
	const [first, second] = sent as [Message, Message];
	const { lease, scan } = (await claim(first)).data;
	expect(scan).toEqual({
		enabled: true,
		pieceBytes: 67_108_864,
		patterns: "all",
		acceptUnscannable: false,
	});
	await owner.ok("settings.change", {
		set: { virusScan: false },
		reason: "Scanned at the proxy",
	});
	expect((await claim(second)).data.scan.enabled).toBe(false);

	await worker(first, "output", { lease, size: 4 });
	world.storage.putLatest(new Uint8Array(4));
	const finish = { lease, outcome: "completed", parts: [{ number: 1, etag: "x" }], cpuMillis: 1 };
	expect((await worker(first, "finish", finish)).status).toBe(200);
});

it("needs a second administrator to weaken the scan, not to strengthen it", async () => {
	await world.person("second@example.com", "Owner");
	const { browser: second } = await world.signInFully("second@example.com");
	const change = (set: object) => owner.ok("settings.change", { set, reason: "Test" });

	expect(await change({ patternScan: "all" })).not.toHaveProperty(
		"approvalId",
		expect.any(String),
	);
	for (const set of [{ virusScan: false }, { patternScan: "off" }, { acceptUnscannable: true }]) {
		expect(await change(set)).toHaveProperty("approvalId", expect.any(String));
	}
	const asked = await change({ virusScan: false });
	await second.ok("approvals.approve", { approvalId: asked.approvalId });
	expect((await owner.get("settings.get", {})).data.effective.virusScan).toBe(false);
});

it("refuses a type of file that the organisation does not accept", async () => {
	await owner.ok("settings.change", { set: { allowedInputs: ["jpeg"] }, reason: "Photos only" });
	const refused = await ada.call("files.createUpload", { departmentId, name: "a.png", size: 9 });

	expect(refused.error?.message).toBe("Your department does not accept png files.");
	await ada.ok("files.createUpload", { departmentId, name: "a.jpg", size: 9 });
});

it("lists files in the order they were given, also over several pages", async () => {
	const names = ["c.png", "a.png", "b.png", "e.png", "d.png"];
	const fileIds: string[] = [];
	for (const name of names) fileIds.push(await upload(ada, name));
	const { id } = await ada.ok("jobs.create", newJob(fileIds));

	const seen: { id: string; inputName: string }[] = [];
	while (seen.length < names.length) {
		const { data } = await ada.get("jobs.tasks", { id, limit: 2, cursor: seen.at(-1)?.id });
		expect(data.length).toBeGreaterThan(0);
		seen.push(...data);
	}
	expect(seen.map((task) => task.inputName)).toEqual(names);
});

it("gives out nothing that no scanner has looked at", async () => {
	const fileId = await upload();
	expect((await ada.call("files.download", { id: fileId })).status).toBe(409);

	const { id } = await ada.ok("jobs.create", newJob([fileId]));
	await release();
	const [message] = sent as [Message];
	const { lease } = (await claim(message)).data;
	await worker(message, "output", { lease, size: 4 });
	world.storage.putLatest(new Uint8Array(4));
	const finish = {
		lease,
		outcome: "completed",
		parts: [{ number: 1, etag: "x" }],
		cpuMillis: 1,
	};

	expect((await worker(message, "finish", finish)).status).toBe(400);
	expect((await ada.get("jobs.tasks", { id })).data[0].resultFileId).toBeNull();

	expect((await worker(message, "finish", { ...finish, scan: "Test 1" })).status).toBe(200);
	expect((await ada.call("files.download", { id: fileId })).status).toBe(200);
});
