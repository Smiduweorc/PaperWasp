import { and, count, eq, gt, inArray } from "drizzle-orm";
import type { Transaction } from "../auth/revocation";
import { files, taskAttempts, tasks } from "../db/schema";
import { recordEvent } from "../notifications/events";
import { finishJobIfDone } from "./progress";

export const MAX_ATTEMPTS = 3;
/** Before the second and the third attempt. */
const RETRY_DELAYS_MS = [30_000, 5 * 60_000];

type TaskRow = typeof tasks.$inferSelect;

/**
 * Call it with the job and the task locked, after the attempt was closed. Only attempts
 * that ran and went wrong count; a message that got lost on the way does not.
 */
export async function retryOrFail(
	tx: Transaction,
	task: TaskRow,
	{ errorCode, mayRetry }: { errorCode: string; mayRetry: boolean },
): Promise<void> {
	const [row] = await tx
		.select({ wrong: count() })
		.from(taskAttempts)
		.where(
			and(
				eq(taskAttempts.taskId, task.id),
				gt(taskAttempts.attempt, task.forgivenAttempts),
				inArray(taskAttempts.outcome, ["failed", "lost"]),
			),
		);
	const wrong = row?.wrong ?? 0;

	if (mayRetry && wrong < MAX_ATTEMPTS) {
		const delay = RETRY_DELAYS_MS[Math.max(0, wrong - 1)] ?? 0;
		await tx
			.update(tasks)
			.set({
				status: "waiting",
				progress: 0,
				leaseHash: null,
				leaseExpiresAt: null,
				tokenHash: null,
				availableAt: new Date(Date.now() + delay),
			})
			.where(eq(tasks.id, task.id));

		return;
	}

	await tx
		.update(tasks)
		.set({ status: "failed", errorCode, finishedAt: new Date() })
		.where(eq(tasks.id, task.id));

	const [source] = await tx.select().from(files).where(eq(files.id, task.inputFileId));
	await recordEvent(tx, {
		departmentId: task.departmentId,
		jobId: task.jobId,
		type: "task.failed",
		data: {
			jobId: task.jobId,
			taskId: task.id,
			status: "failed",
			errorCode,
			sourceFormat: source?.format,
			targetFormat: task.targetFormat,
			links: { job: `/api/v1/jobs/${task.jobId}` },
			fileNames: { input: source?.name },
		},
	});
	await finishJobIfDone(tx, task.jobId, { failed: 1 });
}
