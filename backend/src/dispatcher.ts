import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { deleteExpired } from "./auth/cleanup";
import { env } from "./config/env";
import { storageConfig } from "./config/storage";
import { QUEUES } from "./conversions/catalogue";
import { createDatabase } from "./db";
import { reportBacklog } from "./dispatch/backlog";
import {
	expireEvents,
	expireFiles,
	expireHistory,
	expireOutlived,
	overdueSeconds,
} from "./dispatch/expire";
import { releaseTasks } from "./dispatch/release";
import { buryTask, repairTasks, resendLost } from "./dispatch/repair";
import { countUsage, measureStorage } from "./dispatch/usage";
import { limitsFor } from "./gateway/tasks";
import { logger as log } from "./lib/logger";
import { count, gauge, serveMetrics } from "./lib/metrics";
import { connectBroker, DEAD_QUEUE } from "./lib/queue";
import { s3Storage } from "./lib/storage";
import {
	dispatchDeliveries,
	NOTIFY_CONSUMER_TIMEOUT_MS,
	NOTIFY_QUEUE,
} from "./notifications/dispatch";
import { expireApprovals } from "./services/approval.service";

/** Moves work from PostgreSQL to RabbitMQ, and cleans up. Any number of copies may run. */
const RELEASE_EVERY_MS = 500;
const REPAIR_EVERY_MS = 15_000;
const EXPIRE_EVERY_MS = 10_000;
const HISTORY_EVERY_MS = 10 * 60_000;
const USAGE_EVERY_MS = 60_000;
const CLEANUP_EVERY_MS = 30_000;
/** Longer than the longest task, or RabbitMQ would hand out a task that is still running. */
const GRACE_MS = 5 * 60_000;

const { db, pool } = createDatabase(env.DATABASE_URL, log, 15);
const storage = s3Storage(storageConfig);
const broker = await connectBroker(env.AMQP_URL, log);
const stop = new AbortController();

for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => stop.abort());

await broker.declareQueue(DEAD_QUEUE, GRACE_MS);
await broker.declareQueue(NOTIFY_QUEUE, NOTIFY_CONSUMER_TIMEOUT_MS);
for (const queue of QUEUES) {
	await broker.declareQueue(queue, limitsFor(queue).seconds * 1_000 + GRACE_MS);
}
await broker.consume(DEAD_QUEUE, (message) => buryTask(db, message));

/** Runs `work` until the process stops. One failure is logged and the next round follows. */
async function every(ms: number, name: string, work: () => Promise<number>): Promise<void> {
	count("paperwasp_round_failures_total", { work: name }, 0);

	while (!stop.signal.aborted) {
		try {
			const done = await work();
			if (done > 0) log.info({ event: `${name}.done`, count: done }, `${name} done`);
		} catch (err) {
			count("paperwasp_round_failures_total", { work: name });
			log.error({ event: `${name}.failed`, err }, `${name} failed`);
		}

		await sleep(ms, undefined, { signal: stop.signal }).catch(() => {});
	}
}

const total = (counts: object) =>
	Object.values(counts).reduce((sum: number, count: number) => sum + count, 0);

count("paperwasp_expiry_failures_total", {}, 0);
for (const queue of QUEUES) count("paperwasp_lost_messages_total", { queue }, 0);
reportBacklog(db);
gauge("paperwasp_overdue_file_seconds", async () => [[{}, await overdueSeconds(db)] as const]);
serveMetrics(pool, log);
let usageCountedTo: Date | undefined;

async function bringUsageUpToDate(): Promise<number> {
	for (let rounds = 0; !stop.signal.aborted; rounds++) {
		const result = await countUsage(db, { after: usageCountedTo });
		usageCountedTo = result?.countedTo ?? usageCountedTo;

		// More than one round only on the first run or after an outage.
		if (!result || result.upToDate) return rounds;
	}

	return 0;
}

log.info({ event: "dispatcher.started" }, "dispatcher started");
await Promise.all([
	every(RELEASE_EVERY_MS, "release", async () => {
		// Tasks marked as sent now would only have to be put back.
		if (!broker.connected()) return 0;

		let released = 0;

		for (const queue of QUEUES) {
			const sent = await releaseTasks(db, broker.publish, log, queue, env.QUEUE_WINDOW);
			count("paperwasp_tasks_released_total", { queue }, sent);
			released += sent;
		}

		return released;
	}),
	every(RELEASE_EVERY_MS, "deliveries", async () => {
		if (!broker.connected()) return 0;

		const sent: unknown = await dispatchDeliveries(db, broker.publish);

		return typeof sent === "number" ? sent : 0;
	}),
	every(REPAIR_EVERY_MS, "repair", () => repairTasks(db)),
	every(REPAIR_EVERY_MS, "resend", async () =>
		broker.connected() ? resendLost(db, await broker.heal()) : 0,
	),
	every(EXPIRE_EVERY_MS, "expiry", () => expireFiles(db, storage, log)),
	every(HISTORY_EVERY_MS, "shorter_retention", () => expireOutlived(db)),
	every(CLEANUP_EVERY_MS, "approval_expiry", () =>
		expireApprovals(db, { requestId: randomUUID() }),
	),
	every(USAGE_EVERY_MS, "usage", bringUsageUpToDate),
	every(HISTORY_EVERY_MS, "storage_usage", () => measureStorage(db)),
	every(HISTORY_EVERY_MS, "history", () => expireHistory(db)),
	every(HISTORY_EVERY_MS, "events", () => expireEvents(db)),
	every(CLEANUP_EVERY_MS, "cleanup", async () => total(await deleteExpired(db))),
]);

await broker.close();
await pool.end();
