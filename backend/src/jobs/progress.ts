import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Transaction } from "../auth/revocation";
import { files, jobs, tasks } from "../db/schema";
import { AppError } from "../lib/errors";
import { count } from "../lib/metrics";
import { recordEvent } from "../notifications/events";
import { effectiveSettings } from "../settings/settings";

type JobRow = typeof jobs.$inferSelect;

interface Ended {
	completed?: number;
	failed?: number;
	cancelled?: number;
}

function outcomeOf(job: JobRow): "completed" | "failed" | "cancelled" {
	if (job.cancelledCount > 0) return "cancelled";

	return job.failedCount > 0 ? "failed" : "completed";
}

/** Inputs that no other active job needs start their countdown. */
async function releaseInputs(tx: Transaction, job: JobRow): Promise<void> {
	const { inputKeepHours } = await effectiveSettings(tx, job.departmentId);
	const inputs = tx.select({ id: tasks.inputFileId }).from(tasks).where(eq(tasks.jobId, job.id));

	await tx
		.update(files)
		.set({ expiresAt: new Date(Date.now() + inputKeepHours * 60 * 60_000) })
		.where(
			and(
				inArray(files.id, inputs),
				isNull(files.expiresAt),
				sql`not exists (select 1 from ${tasks} t where t.input_file_id = ${files.id}
					and t.status in ('waiting', 'queued', 'running'))`,
			),
		);
}

/** Adds ended tasks to the job's counts, and ends the job with its last task. */
export async function finishJobIfDone(
	tx: Transaction,
	jobId: string,
	{ completed = 0, failed = 0, cancelled = 0 }: Ended,
): Promise<JobRow> {
	const [job] = await tx
		.update(jobs)
		.set({
			completedCount: sql`${jobs.completedCount} + ${completed}`,
			failedCount: sql`${jobs.failedCount} + ${failed}`,
			cancelledCount: sql`${jobs.cancelledCount} + ${cancelled}`,
		})
		.where(eq(jobs.id, jobId))
		.returning();

	if (!job) throw new AppError("NOT_FOUND", "There is no such job.");

	const ended = job.completedCount + job.failedCount + job.cancelledCount;

	if (ended > job.taskCount) throw new Error(`Job ${jobId} counted a task twice`);

	// Before the commit. A rollback after this is rare enough for a metric.
	for (const [outcome, tasks] of Object.entries({ completed, failed, cancelled })) {
		if (tasks > 0) count("paperwasp_tasks_ended_total", { outcome }, tasks);
	}

	if (ended < job.taskCount || job.status !== "active") return job;

	const status = outcomeOf(job);
	const finishedAt = new Date();
	await tx.update(jobs).set({ status, finishedAt }).where(eq(jobs.id, jobId));
	await releaseInputs(tx, job);
	await recordEvent(tx, {
		departmentId: job.departmentId,
		jobId,
		type: `job.${status}`,
		data: {
			jobId,
			status,
			counts: {
				total: job.taskCount,
				completed: job.completedCount,
				failed: job.failedCount,
				cancelled: job.cancelledCount,
			},
			links: { job: `/api/v1/jobs/${jobId}` },
		},
	});

	return { ...job, status, finishedAt };
}
