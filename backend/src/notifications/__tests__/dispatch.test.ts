import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { Database } from "../../db";
import { deliveries, events } from "../../db/schema";
import { createTestDatabase } from "../../test/db";
import { dispatchDeliveries } from "../dispatch";
import { recordEvent } from "../events";
import { nextAttemptAt, parseRetryAfterMs } from "../schedule";
import { addDepartment, addEndpoint, addEvent, addJob, onlyDelivery } from "./fixtures";

const NOW = new Date("2030-03-01T12:00:00.000Z");
const URL = "https://hooks.example.com/x";

let db: Database;
let departmentId: string;

beforeEach(async () => {
	db = await createTestDatabase();
	departmentId = await addDepartment(db);
});

describe("recordEvent", () => {
	it("makes a delivery for each endpoint that wants the event", async () => {
		const wanted = await addEndpoint(db, departmentId, URL);
		await addEndpoint(db, departmentId, URL, { events: ["job.failed"] });
		await addEndpoint(db, departmentId, URL, { disabledAt: NOW });
		await addEndpoint(db, await addDepartment(db, "HR"), URL);
		const { eventId } = await addEvent(db, departmentId);

		expect(await db.select().from(deliveries)).toMatchObject([
			{ endpointId: wanted, eventId, departmentId, status: "waiting", attempts: 0 },
		]);
	});

	it("leaves nothing behind when its transaction is rolled back", async () => {
		await addEndpoint(db, departmentId, URL);
		const jobId = await addJob(db, departmentId);

		await expect(
			db.transaction(async (tx) => {
				const data = { jobId, status: "completed" };
				await recordEvent(tx, { departmentId, jobId, type: "job.completed", data });
				throw new Error("later step failed");
			}),
		).rejects.toThrow("later step failed");
		expect(await db.select().from(events)).toEqual([]);
		expect(await db.select().from(deliveries)).toEqual([]);
	});
});

describe("dispatchDeliveries", () => {
	it("publishes more than one batch, each delivery once", async () => {
		const endpointId = await addEndpoint(db, departmentId, URL);
		const { eventId } = await addEvent(db, departmentId);
		await db
			.insert(deliveries)
			.values(Array.from({ length: 204 }, () => ({ eventId, endpointId, departmentId })));
		const sent: string[] = [];

		expect(
			await dispatchDeliveries(
				db,
				async (queue, message) => void sent.push(`${queue} ${JSON.stringify(message)}`),
				NOW,
			),
		).toBe(205);
		expect(new Set(sent).size).toBe(205);
		expect(sent[0]).toMatch(/^notify \{"deliveryId":"[0-9a-f-]{36}"\}$/);
		expect(await dispatchDeliveries(db, async () => {}, NOW)).toBe(0);
	});

	it("puts a delivery back when RabbitMQ does not take it", async () => {
		const id = await addEndpoint(db, departmentId, URL);
		await addEvent(db, departmentId);

		await expect(
			dispatchDeliveries(db, () => Promise.reject(new Error("no confirm")), NOW),
		).rejects.toThrow("1 deliveries could not be queued");
		expect(await onlyDelivery(db, id)).toMatchObject({ status: "waiting", queuedAt: null });
	});

	it("sends one that was queued for 10 minutes again", async () => {
		const id = await addEndpoint(db, departmentId, URL);
		await addEvent(db, departmentId);
		await dispatchDeliveries(db, async () => {}, NOW);

		const later = (iso: string) => dispatchDeliveries(db, async () => {}, new Date(iso));
		expect(await later("2030-03-01T12:09:59.999Z")).toBe(0);
		expect(await later("2030-03-01T12:10:00.000Z")).toBe(1);
		await db
			.update(deliveries)
			.set({ status: "delivered" })
			.where(eq(deliveries.endpointId, id));
		expect(await later("2030-03-02T12:00:00.000Z")).toBe(0);
	});
});

describe("schedule", () => {
	it("adds up to a fifth", () => {
		expect(nextAttemptAt(1, 0, NOW, () => 0.5)?.toISOString()).toBe("2030-03-01T12:00:05.500Z");
		expect(nextAttemptAt(5, 0, NOW, () => 1)?.toISOString()).toBe("2030-03-02T00:00:00.000Z");
		expect(nextAttemptAt(6, 0, NOW)).toBeNull();
	});

	it.each([
		["120", 120_000],
		["0.65", 650],
		["Fri, 01 Mar 2030 12:01:00 GMT", 60_000],
		["Fri, 01 Mar 2030 11:00:00 GMT", 0],
		["soon", 0],
		["-5", 0],
		[null, 0],
	])("reads Retry-After %s as %i ms", (value, expected) => {
		expect(parseRetryAfterMs(value, NOW)).toBe(expected);
	});
});
