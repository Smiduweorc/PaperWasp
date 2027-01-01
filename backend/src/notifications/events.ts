import { and, arrayContains, eq, isNull, sql } from "drizzle-orm";
import type { Transaction } from "../auth/revocation";
import { deliveries, events, webhookEndpoints } from "../db/schema";
import { AppError } from "../lib/errors";

export const EVENT_TYPES = [
	"task.completed",
	"task.failed",
	"job.completed",
	"job.failed",
	"job.cancelled",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** Sent to other systems. IDs, statuses and API paths, never file bytes or signed links. */
export interface EventData {
	jobId: string;
	status: string;
	taskId?: string;
	/** Fetch the result with the API, which checks who asks. */
	resultFileId?: string;
	sourceFormat?: string;
	targetFormat?: string;
	errorCode?: string;
	counts?: { total: number; completed: number; failed: number; cancelled: number };
	/** API paths, such as `/api/v1/jobs/{id}`. */
	links?: { job?: string; result?: string };
	/** Removed on delivery unless the endpoint includes file names. */
	fileNames?: { input?: string; result?: string };
}

export interface NewEvent {
	departmentId: string;
	jobId: string;
	type: EventType;
	data: EventData;
}

/**
 * Records what happened, with one waiting delivery per endpoint that wants it. Pass the
 * transaction of the change, so that neither exists without the other. Returns the event's id.
 */
export async function recordEvent(tx: Transaction, event: NewEvent): Promise<string> {
	const [row] = await tx
		.insert(events)
		// The clock, not the transaction's start: callers hold the job's lock, so a job's
		// events are then in the order they happened, which live streams page by.
		.values({ ...event, data: { ...event.data }, createdAt: sql`clock_timestamp()` })
		.returning({ id: events.id });

	if (!row) throw new AppError("INTERNAL", "Insert returned no row");

	// Locked, or deleting an endpoint at this moment would fail the caller's transaction.
	const endpoints = await tx
		.select({ id: webhookEndpoints.id })
		.from(webhookEndpoints)
		.where(
			and(
				eq(webhookEndpoints.departmentId, event.departmentId),
				isNull(webhookEndpoints.disabledAt),
				arrayContains(webhookEndpoints.events, [event.type]),
			),
		)
		.for("key share");

	if (endpoints.length > 0) {
		await tx.insert(deliveries).values(
			endpoints.map(({ id }) => ({
				eventId: row.id,
				endpointId: id,
				departmentId: event.departmentId,
			})),
		);
	}

	return row.id;
}
