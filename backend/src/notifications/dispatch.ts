import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import type { Database } from "../db";
import { deliveries } from "../db/schema";
import type { Publish } from "../lib/queue";

export const NOTIFY_QUEUE = "notify";
/** RabbitMQ refuses a second declaration with another value, and dispatcher.ts makes one. */
export const NOTIFY_CONSUMER_TIMEOUT_MS = 5 * 60_000;

const BATCH = 100;
const BATCHES_MAX = 10;
const STUCK_AFTER_MS = 10 * 60_000;

/**
 * Marks up to one batch as queued. Before publishing, because a Notifier ignores deliveries
 * that are not queued and could otherwise be faster than this commit.
 */
function takeBatch(db: Database, now: Date): Promise<string[]> {
	const due = and(eq(deliveries.status, "waiting"), lte(deliveries.nextAttemptAt, now));
	// Sent but never claimed, or claimed by a Notifier that died.
	const stuck = and(
		eq(deliveries.status, "queued"),
		lte(
			sql`coalesce(${deliveries.queuedAt}, ${deliveries.nextAttemptAt})`,
			new Date(now.getTime() - STUCK_AFTER_MS).toISOString(),
		),
	);

	return db.transaction(async (tx) => {
		const ids: string[] = [];

		// Two queries, so that each can use its own partial index.
		for (const condition of [due, stuck]) {
			const rows = await tx
				.select({ id: deliveries.id })
				.from(deliveries)
				.where(condition)
				.orderBy(asc(deliveries.nextAttemptAt))
				.limit(BATCH)
				.for("update", { skipLocked: true });
			ids.push(...rows.map(({ id }) => id));
		}

		if (ids.length > 0) {
			await tx
				.update(deliveries)
				.set({ status: "queued", queuedAt: now })
				.where(inArray(deliveries.id, ids));
		}

		return ids;
	});
}

/**
 * Hands due deliveries to the Notifiers and returns how many. The Dispatcher calls it every
 * cycle; several copies may run at once. Throws when RabbitMQ refuses a message, after
 * putting those deliveries back.
 */
export async function dispatchDeliveries(
	db: Database,
	publish: Publish,
	now = new Date(),
): Promise<number> {
	let sent = 0;

	for (let batch = 0; batch < BATCHES_MAX; batch++) {
		const ids = await takeBatch(db, now);

		if (ids.length === 0) break;

		const results = await Promise.allSettled(
			ids.map((deliveryId) => publish(NOTIFY_QUEUE, { deliveryId })),
		);
		const unsent = ids.filter((_, index) => results[index]?.status === "rejected");
		sent += ids.length - unsent.length;

		if (unsent.length > 0) {
			// Not if a Notifier has it after all: a late confirm looks like a failure here.
			await db
				.update(deliveries)
				.set({ status: "waiting", queuedAt: null })
				.where(
					and(
						inArray(deliveries.id, unsent),
						eq(deliveries.status, "queued"),
						eq(deliveries.queuedAt, now),
					),
				);

			throw new AggregateError(
				results.flatMap((result) => (result.status === "rejected" ? [result.reason] : [])),
				`${unsent.length} deliveries could not be queued`,
			);
		}
	}

	return sent;
}
