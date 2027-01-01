import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Database } from "../../db";
import { deliveries, departments, jobs, webhookEndpoints } from "../../db/schema";
import { encrypt } from "../../lib/secrets";
import { type EventData, type EventType, recordEvent } from "../events";

export const SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";

export async function addDepartment(db: Database, name = "Finance"): Promise<string> {
	const id = randomUUID();
	await db.insert(departments).values({ id, name });

	return id;
}

export async function addEndpoint(
	db: Database,
	departmentId: string,
	url: string,
	values: Partial<typeof webhookEndpoints.$inferInsert> = {},
): Promise<string> {
	const id = randomUUID();
	await db.insert(webhookEndpoints).values({
		id,
		departmentId,
		kind: "webhook",
		name: "Test",
		host: new URL(url).host,
		encryptedUrl: encrypt(url, id),
		encryptedSecret: values.kind === "discord" ? null : encrypt(SECRET, id),
		events: ["job.completed"],
		...values,
	});

	return id;
}

export async function addJob(db: Database, departmentId: string): Promise<string> {
	const id = randomUUID();
	await db.insert(jobs).values({
		id,
		departmentId,
		createdById: randomUUID(),
		taskCount: 1,
		keepHours: 24,
		requestHash: "x",
	});

	return id;
}

export async function addEvent(
	db: Database,
	departmentId: string,
	type: EventType = "job.completed",
	data: Partial<EventData> = {},
) {
	const jobId = await addJob(db, departmentId);
	const eventId = await recordEvent(db, {
		departmentId,
		jobId,
		type,
		data: { jobId, status: "completed", ...data },
	});

	return { jobId, eventId };
}

export async function onlyDelivery(db: Database, endpointId: string) {
	const [row, ...others] = await db
		.select()
		.from(deliveries)
		.where(eq(deliveries.endpointId, endpointId));

	if (!row || others.length > 0) throw new Error(`Expected one delivery, got ${others.length}`);

	return row;
}

export async function endpointRow(db: Database, id: string) {
	const [row] = await db.select().from(webhookEndpoints).where(eq(webhookEndpoints.id, id));

	if (!row) throw new Error("No endpoint");

	return row;
}
