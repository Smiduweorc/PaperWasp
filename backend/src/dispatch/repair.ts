import { and, count as countRows, eq, isNull, lt } from "drizzle-orm";
import type { Transaction } from "../auth/revocation";
import type { Database } from "../db";
import { jobs, taskAttempts, tasks } from "../db/schema";
import { retryOrFail } from "../jobs/retry";
import { count } from "../lib/metrics";

/** A message nobody claimed for this long is taken for lost, whatever RabbitMQ says. */
const UNCLAIMED_MS = 10 * 60_000;
/** After this, RabbitMQ is asked whether it still has the message. */
const DOUBTFUL_MS = 60_000;
/**
 * RabbitMQ hands a dead worker's task to another within a minute. Longer than this
 * without a heartbeat means that the message is gone as well.
 */
const SILENT_MS = 5 * 60_000;
const BATCH = 200;

const queuedBefore = (ms: number) =>
	and(eq(tasks.status, "queued"), lt(tasks.queuedAt, new Date(Date.now() - ms)));

async function lostTasks(db: Database) {
	const unclaimed = await db
		.select({ id: tasks.id, jobId: tasks.jobId })
		.from(tasks)
		.where(queuedBefore(UNCLAIMED_MS))
		.limit(BATCH);
	const silent = await db
		.select({ id: tasks.id, jobId: tasks.jobId })
		.from(tasks)
		.where(
			and(
				eq(tasks.status, "running"),
				lt(tasks.leaseExpiresAt, new Date(Date.now() - SILENT_MS)),
			),
		)
		.limit(BATCH);

	return { unclaimed, silent };
}

async function giveUpOnAttempt(tx: Transaction, taskId: string, jobId: string): Promise<void> {
	await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, jobId)).for("update");
	const [task] = await tx.select().from(tasks).where(eq(tasks.id, taskId)).for("update");

	if (task?.status !== "running" && task?.status !== "queued") return;

	await tx
		.update(taskAttempts)
		.set({ outcome: "lost", finishedAt: new Date() })
		.where(and(eq(taskAttempts.taskId, taskId), isNull(taskAttempts.outcome)));
	count("paperwasp_task_attempts_total", { family: task.family, outcome: "lost" });
	await retryOrFail(tx, task, { errorCode: "converter_failed", mayRetry: true });
}

/** Finds tasks that no message and no worker will bring back. Returns how many. */
export async function repairTasks(db: Database): Promise<number> {
	const { unclaimed, silent } = await lostTasks(db);

	for (const { id } of unclaimed) {
		// Nobody started it, so it does not count as an attempt. The old message is void, and the
		// task keeps its place.
		await db
			.update(tasks)
			.set({ status: "waiting", tokenHash: null })
			.where(and(eq(tasks.id, id), queuedBefore(UNCLAIMED_MS)));
	}

	for (const { id, jobId } of silent) {
		await db.transaction((tx) => giveUpOnAttempt(tx, id, jobId));
	}

	return unclaimed.length + silent.length;
}

/**
 * Sends tasks again whose messages RabbitMQ does not have, and returns how many. They would
 * otherwise fill the queue's window and hold up everybody until UNCLAIMED_MS. It cannot tell which
 * ones are missing, so all doubtful ones of the queue go again. A message that was still there
 * is void then, and the worker drops it. `ready` has the messages waiting in each queue.
 */
export async function resendLost(
	db: Database,
	ready: ReadonlyMap<string, number>,
): Promise<number> {
	const doubtful = await db
		.select({ queue: tasks.queue, tasks: countRows() })
		.from(tasks)
		.where(queuedBefore(DOUBTFUL_MS))
		.groupBy(tasks.queue);
	let resent = 0;

	for (const { queue, tasks: waiting } of doubtful) {
		if ((ready.get(queue) ?? 0) >= waiting) continue;

		const lost = await db
			.update(tasks)
			.set({ status: "waiting", tokenHash: null })
			.where(and(eq(tasks.queue, queue), queuedBefore(DOUBTFUL_MS)))
			.returning({ id: tasks.id });
		count("paperwasp_lost_messages_total", { queue }, lost.length);
		resent += lost.length;
	}

	return resent;
}

/** A task whose message was returned too often, usually because it kills its worker. */
export async function buryTask(db: Database, message: unknown): Promise<void> {
	const { taskId, attempt } = (message ?? {}) as { taskId?: string; attempt?: number };
	if (!taskId || !attempt) return;

	const [task] = await db.select().from(tasks).where(eq(tasks.id, taskId));

	if (task?.attempt !== attempt) return;

	await db.transaction(async (tx) => {
		await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, task.jobId)).for("update");
		const [now] = await tx.select().from(tasks).where(eq(tasks.id, taskId)).for("update");

		if (now?.attempt !== attempt || !["queued", "running"].includes(now.status)) return;

		await tx
			.update(taskAttempts)
			.set({ outcome: "lost", finishedAt: new Date() })
			.where(and(eq(taskAttempts.taskId, taskId), isNull(taskAttempts.outcome)));
		count("paperwasp_task_attempts_total", { family: now.family, outcome: "lost" });
		await retryOrFail(tx, now, { errorCode: "converter_failed", mayRetry: false });
	});
}
