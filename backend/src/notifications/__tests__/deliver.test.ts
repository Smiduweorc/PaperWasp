import { eq } from "drizzle-orm";
import { Webhook } from "standardwebhooks";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "../../db";
import { auditEvents, deliveries, webhookEndpoints } from "../../db/schema";
import { createTestDatabase } from "../../test/db";
import { recordingLogger } from "../../test/log";
import { type DeliverDeps, deliver } from "../deliver";
import { dispatchDeliveries } from "../dispatch";
import { createTransport } from "../transport";
import {
	addDepartment,
	addEndpoint,
	addEvent,
	endpointRow,
	onlyDelivery,
	SECRET,
} from "./fixtures";
import { type Receiver, respond, startReceiver } from "./receiver";

const TOKEN = "path-token-71c2";

let receiver: Receiver;
let db: Database;
let departmentId: string;
let deps: DeliverDeps;
let clock: Date;
let lines: Record<string, unknown>[];

beforeAll(async () => {
	receiver = await startReceiver();
});
afterAll(() => receiver.close());

beforeEach(async () => {
	receiver.received.length = 0;
	receiver.answer = respond(200);
	db = await createTestDatabase();
	departmentId = await addDepartment(db);
	clock = new Date("2030-03-01T12:00:00.000Z");
	const recording = recordingLogger();
	lines = recording.lines;
	deps = {
		db,
		log: recording.log,
		send: createTransport({ allowedHosts: ["127.0.0.1"], ca: receiver.ca, timeoutMs: 300 }),
		webUrl: "https://files.example.com",
		random: () => 0,
		now: () => clock,
	};
});

const address = () => `https://127.0.0.1:${receiver.port}/${TOKEN}`;

/** One round of the Dispatcher and the Notifier. */
async function round(at?: string): Promise<number> {
	if (at) clock = new Date(at);

	const ids: string[] = [];
	await dispatchDeliveries(
		db,
		async (_queue, message) => void ids.push((message as { deliveryId: string }).deliveryId),
		clock,
	);
	for (const id of ids) await deliver(deps, id);

	return ids.length;
}

async function failing(answer: Receiver["answer"]) {
	receiver.answer = answer;
	const id = await addEndpoint(db, departmentId, address());
	await addEvent(db, departmentId);
	await round();

	return { id, delivery: await onlyDelivery(db, id) };
}

describe("a signed webhook", () => {
	it("verifies with the Standard Webhooks library", async () => {
		const id = await addEndpoint(db, departmentId, address());
		const { jobId, eventId } = await addEvent(db, departmentId, "job.completed", {
			fileNames: { input: "salaries.docx" },
		});
		// The library refuses timestamps far from now.
		await round(new Date().toISOString());

		const [request] = receiver.received;
		const headers = request?.headers as Record<string, string>;
		expect(receiver.received).toHaveLength(1);
		expect(headers["webhook-id"]).toBe(eventId);
		expect(new Webhook(SECRET).verify(request?.body ?? "", headers)).toEqual({
			type: "job.completed",
			timestamp: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
			data: { jobId, status: "completed" },
		});
		expect(() => new Webhook(SECRET).verify(`${request?.body} `, headers)).toThrow();
		expect(await onlyDelivery(db, id)).toMatchObject({
			status: "delivered",
			attempts: 1,
			lastStatusCode: 200,
			lastError: null,
		});
	});

	it("includes file names only where the endpoint asks for them", async () => {
		await addEndpoint(db, departmentId, address(), { includeFileNames: true });
		await addEvent(db, departmentId, "job.completed", { fileNames: { input: "a.docx" } });
		await round();

		expect(JSON.parse(receiver.received[0]?.body ?? "").data.fileNames).toEqual({
			input: "a.docx",
		});
	});

	it("is sent once when its message arrives again", async () => {
		const id = await addEndpoint(db, departmentId, address());
		await addEvent(db, departmentId);
		await round();
		const delivery = await onlyDelivery(db, id);
		await deliver(deps, delivery.id);
		await deliver(deps, delivery.id);

		expect(receiver.received).toHaveLength(1);
	});

	it("is sent once when two Notifiers get the message at the same time", async () => {
		const id = await addEndpoint(db, departmentId, address());
		await addEvent(db, departmentId);
		const { id: deliveryId } = await onlyDelivery(db, id);
		await dispatchDeliveries(db, async () => {}, clock);
		await Promise.all([deliver(deps, deliveryId), deliver(deps, deliveryId)]);

		expect(receiver.received).toHaveLength(1);
	});
});

describe("retries", () => {
	it("follow the schedule, then stop", async () => {
		receiver.answer = respond(500, "broken");
		const id = await addEndpoint(db, departmentId, address());
		await addEvent(db, departmentId);

		for (const [at, next] of [
			["2030-03-01T12:00:00.000Z", "2030-03-01T12:00:05.000Z"],
			["2030-03-01T12:00:05.000Z", "2030-03-01T12:05:05.000Z"],
			["2030-03-01T12:05:05.000Z", "2030-03-01T12:35:05.000Z"],
			["2030-03-01T12:35:05.000Z", "2030-03-01T14:35:05.000Z"],
			["2030-03-01T14:35:05.000Z", "2030-03-02T00:35:05.000Z"],
		] as const) {
			await round(at);
			const delivery = await onlyDelivery(db, id);
			expect(delivery).toMatchObject({ status: "waiting", lastError: "HTTP 500: broken" });
			expect(delivery.nextAttemptAt.toISOString()).toBe(next);
		}

		expect(await round("2030-03-02T00:35:04.999Z")).toBe(0);
		await round("2030-03-02T00:35:05.000Z");
		expect(await onlyDelivery(db, id)).toMatchObject({ status: "failed", attempts: 6 });
		expect(await round("2030-03-09T00:00:00.000Z")).toBe(0);
		expect(receiver.received).toHaveLength(6);
	});

	it("wait as long as Retry-After asks", async () => {
		const { delivery } = await failing(respond(429, "", { "retry-after": "90" }));

		expect(delivery.nextAttemptAt.toISOString()).toBe("2030-03-01T12:01:30.000Z");
	});

	it("wait 10 hours at most", async () => {
		const { delivery } = await failing(respond(503, "", { "retry-after": "999999" }));

		expect(delivery.nextAttemptAt.toISOString()).toBe("2030-03-01T22:00:00.000Z");
	});

	it("start again after a Notifier died in the middle", async () => {
		const id = await addEndpoint(db, departmentId, address());
		await addEvent(db, departmentId);
		await dispatchDeliveries(db, async () => {}, clock);
		// What a claim leaves behind.
		await db.update(deliveries).set({ queuedAt: null, nextAttemptAt: clock, attempts: 1 });

		expect(await round("2030-03-01T12:09:59.000Z")).toBe(0);
		expect(await round("2030-03-01T12:10:00.000Z")).toBe(1);
		expect(await onlyDelivery(db, id)).toMatchObject({ status: "delivered", attempts: 2 });
	});
});

describe("a receiver that is gone", () => {
	const audits = () =>
		db.select().from(auditEvents).where(eq(auditEvents.action, "webhook.disabled"));

	it("is disabled at once by 410", async () => {
		const { id, delivery } = await failing(respond(410));

		expect(delivery).toMatchObject({ status: "failed", attempts: 1, lastStatusCode: 410 });
		expect((await endpointRow(db, id)).disabledAt).toEqual(clock);
		expect(await audits()).toMatchObject([
			{ actorId: null, targetId: id, departmentId, detail: { by: "system" } },
		]);
	});

	it("is disabled after three days of failures, not before", async () => {
		const { id } = await failing(respond(500));
		await addEvent(db, departmentId);
		await round("2030-03-04T11:59:59.000Z");
		expect((await endpointRow(db, id)).disabledAt).toBeNull();

		await addEvent(db, departmentId);
		await round("2030-03-04T12:00:00.000Z");
		expect((await endpointRow(db, id)).disabledAt).toEqual(clock);
		expect(await audits()).toHaveLength(1);
	});

	it("starts from zero after one success", async () => {
		const { id } = await failing(respond(500));
		receiver.answer = respond(204);
		await round("2030-03-03T12:00:00.000Z");

		expect((await endpointRow(db, id)).failingSince).toBeNull();
	});

	it("gets nothing that was still waiting when it was disabled", async () => {
		const id = await addEndpoint(db, departmentId, address());
		await addEvent(db, departmentId);
		await db.update(webhookEndpoints).set({ disabledAt: clock });
		await round();

		expect(receiver.received).toHaveLength(0);
		expect(await onlyDelivery(db, id)).toMatchObject({ status: "failed", attempts: 0 });
	});
});

describe("a request that must not or cannot succeed", () => {
	it("does not follow a redirect", async () => {
		const { delivery } = await failing(
			respond(307, "", { location: `https://127.0.0.1:${receiver.port}/elsewhere` }),
		);

		expect(receiver.received.map(({ path }) => path)).toEqual([`/${TOKEN}`]);
		expect(delivery).toMatchObject({ status: "waiting", lastStatusCode: 307 });
	});

	it.each<[string, Receiver["answer"]]>([
		["never answers", () => {}],
		[
			"answers with an error and then stalls",
			(response) => void response.writeHead(500).write("x"),
		],
	])("gives up on a receiver that %s", async (_name, answer) => {
		const { delivery } = await failing(answer);

		expect(delivery).toMatchObject({
			status: "waiting",
			lastStatusCode: null,
			lastError: "No answer within 15 seconds.",
		});
	});

	it.each([
		"https://127.0.0.1/hook",
		"https://2130706433/hook",
		"https://10.1.2.3/hook",
		"https://169.254.169.254/latest",
		"https://[::1]/hook",
		"https://[::ffff:10.0.0.1]/hook",
		"https://localhost/hook",
		"http://example.com/hook",
	])("refuses %s", async (url) => {
		deps.send = createTransport({});
		const id = await addEndpoint(db, departmentId, url);
		await addEvent(db, departmentId);
		await round();

		expect((await onlyDelivery(db, id)).lastError).toBe("This address is not allowed.");
	});

	it("keeps the first part of a long answer, without the address or control characters", async () => {
		const { delivery } = await failing(
			respond(404, `Cannot POST /${TOKEN}\u0000${"x".repeat(100_000)}`),
		);

		expect(delivery.lastError).toMatch(/^HTTP 404: Cannot POST \/\[hidden\] x+$/);
		expect(delivery.lastError).toHaveLength(500);
	});

	it("leaves neither address nor secret in the database or the log", async () => {
		await failing(respond(500, `no ${TOKEN}`));
		await failing((response) => void response.destroy());
		const stored = JSON.stringify([
			await db.select().from(webhookEndpoints),
			await db.select().from(deliveries),
			await db.select().from(auditEvents),
			lines,
		]);

		expect(lines.length).toBeGreaterThan(0);
		expect(stored).not.toContain(TOKEN);
		expect(stored).not.toContain(SECRET.slice(6));
	});
});

describe("Discord", () => {
	it("gets a link, no mentions, and no formatting from file names", async () => {
		await addEndpoint(db, departmentId, address(), {
			kind: "discord",
			includeFileNames: true,
			events: ["task.completed"],
		});
		const { jobId } = await addEvent(db, departmentId, "task.completed", {
			fileNames: { input: "@everyone `[x](https://evil.example)\n.docx" },
		});
		await round();

		expect(JSON.parse(receiver.received[0]?.body ?? "")).toEqual({
			content: `A file was converted.\n\`@everyone  [x](https://evil.example) .docx\`\nhttps://files.example.com/jobs/${jobId}`,
			allowed_mentions: { parse: [] },
		});
		expect(receiver.received[0]?.headers["webhook-signature"]).toBeUndefined();
	});

	it("gets no file name unless the endpoint includes them", async () => {
		await addEndpoint(db, departmentId, address(), { kind: "discord" });
		await addEvent(db, departmentId, "job.completed", { fileNames: { input: "a.docx" } });
		await round();

		expect(receiver.received[0]?.body).not.toContain("a.docx");
	});
});
