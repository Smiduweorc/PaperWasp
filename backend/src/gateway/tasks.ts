import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Transaction } from "../auth/revocation";
import { resultFormat, scansInPieces } from "../conversions/catalogue";
import type { Database } from "../db";
import { files, jobs, taskAttempts, tasks } from "../db/schema";
import { finishJobIfDone } from "../jobs/progress";
import { retryOrFail } from "../jobs/retry";
import { AppError, parseInput } from "../lib/errors";
import type { Logger } from "../lib/logger";
import { count } from "../lib/metrics";
import { hashesMatch, randomToken, sha256 } from "../lib/secrets";
import { partSizes, type Storage } from "../lib/storage";
import { ClaimInput, FinishInput, HeartbeatInput, OutputInput } from "../models/worker";
import { recordEvent } from "../notifications/events";
import { writeAudit } from "../services/audit.service";
import { effectiveSettings, type Settings } from "../settings/settings";

type TaskRow = typeof tasks.$inferSelect;

export interface GatewayDeps {
	db: Database;
	log: Logger;
	storage: Storage;
	/** Tells the API copies that a job changed. Never fails the call. */
	announce: (jobId: string) => void;
}

interface TaskCall {
	taskId: string;
	token: string;
	requestId: string;
}

export const LEASE_MS = 60_000;
const HEARTBEAT_SECONDS = 15;
const GIB = 1024 ** 3;

/** More than any normal file takes. Stops a file that would run for ever. */
const LIMITS: Record<string, { seconds: number; memoryBytes: number; outputBytes: number }> = {
	"convert.image": { seconds: 300, memoryBytes: 2 * GIB, outputBytes: GIB },
	"convert.document": { seconds: 600, memoryBytes: 2 * GIB, outputBytes: 2 * GIB },
	"convert.media": { seconds: 3_600, memoryBytes: 4 * GIB, outputBytes: 4 * GIB },
	"convert.media-large": { seconds: 6 * 3_600, memoryBytes: 4 * GIB, outputBytes: 20 * GIB },
	"convert.ebook": { seconds: 600, memoryBytes: 2 * GIB, outputBytes: GIB },
	"convert.data": { seconds: 120, memoryBytes: GIB, outputBytes: 2 * GIB },
};

export function limitsFor(queue: string) {
	const limits = LIMITS[queue];

	if (!limits) throw new Error(`No limits for queue ${queue}`);

	return limits;
}

const notYours = () => new AppError("CONFLICT", "This task is no longer yours.");

/** Locks the job before the task, as cancelling does, so the two cannot block each other. */
async function lockTask(tx: Transaction, { taskId, token }: TaskCall): Promise<TaskRow> {
	const [owner] = await tx.select({ jobId: tasks.jobId }).from(tasks).where(eq(tasks.id, taskId));

	if (!owner) throw new AppError("NOT_FOUND", "There is no such task.");

	await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, owner.jobId)).for("update");
	const [task] = await tx.select().from(tasks).where(eq(tasks.id, taskId)).for("update");

	if (!task) throw new AppError("NOT_FOUND", "There is no such task.");

	if (!task.tokenHash || !hashesMatch(task.tokenHash, sha256(token))) {
		throw new AppError("UNAUTHORIZED", "Wrong token.");
	}

	return task;
}

function requireLease(task: TaskRow, lease: string): void {
	if (!task.leaseHash || !hashesMatch(task.leaseHash, sha256(lease))) throw notYours();
}

/** Closes an attempt whose worker went silent, before the next one starts. */
async function closeLostAttempt(tx: Transaction, { id, family }: TaskRow): Promise<void> {
	const lost = await tx
		.update(taskAttempts)
		.set({ outcome: "lost", finishedAt: new Date() })
		.where(and(eq(taskAttempts.taskId, id), isNull(taskAttempts.outcome)))
		.returning({ id: taskAttempts.id });
	count("paperwasp_task_attempts_total", { family, outcome: "lost" }, lost.length);
}

async function startAttempt(tx: Transaction, task: TaskRow, workerId: string, leaseHash: string) {
	const { id: taskId, departmentId, attempt } = task;
	await tx.insert(taskAttempts).values({ taskId, departmentId, attempt, workerId });
	await tx
		.update(tasks)
		.set({
			status: "running",
			progress: 0,
			leaseHash,
			leaseExpiresAt: new Date(Date.now() + LEASE_MS),
		})
		.where(eq(tasks.id, taskId));
}

/** What the worker has to do before it opens the file. */
function scanPlan(format: string, settings: Settings) {
	return {
		enabled: settings.virusScan,
		// Null: only as a whole.
		pieceBytes: scansInPieces(format) ? settings.scanPieceBytes : null,
		patterns: settings.patternScan,
		acceptUnscannable: settings.acceptUnscannable,
	};
}

export async function claimTask(deps: GatewayDeps, call: TaskCall, input: unknown) {
	const { workerId, attempt } = parseInput(ClaimInput, input);
	const lease = randomToken();

	const { task, file, gone, settings } = await deps.db.transaction(async (tx) => {
		const task = await lockTask(tx, call);

		if (task.attempt !== attempt || !["queued", "running"].includes(task.status))
			throw notYours();

		const [file] = await tx.select().from(files).where(eq(files.id, task.inputFileId));
		const settings = await effectiveSettings(tx, task.departmentId);

		if (!file) throw notYours();

		await closeLostAttempt(tx, task);

		if (file.status !== "ready") {
			// Another task found it infected. Without an end here it would be sent for ever.
			await retryOrFail(tx, task, { errorCode: "infected", mayRetry: false });

			return { task, file, gone: true, settings };
		}

		await startAttempt(tx, task, workerId, sha256(lease));

		return { task, file, gone: false, settings };
	});

	deps.announce(task.jobId);

	if (gone) throw notYours();

	return {
		lease,
		heartbeatSeconds: HEARTBEAT_SECONDS,
		input: {
			url: await deps.storage.downloadUrl("worker", file.storageKey, "input"),
			size: file.size,
			format: file.format,
		},
		scan: scanPlan(file.format, settings),
		target: task.targetFormat,
		resultFormat: resultFormat(file.format, task.targetFormat),
		options: task.options,
		limits: limitsFor(task.queue),
	};
}

export async function heartbeat(deps: GatewayDeps, call: TaskCall, input: unknown) {
	const { lease, progress } = parseInput(HeartbeatInput, input);
	// One statement and no lock on the job: this is the most frequent call.
	const [task] = await deps.db
		.update(tasks)
		.set({ leaseExpiresAt: new Date(Date.now() + LEASE_MS), progress })
		.where(
			and(
				eq(tasks.id, call.taskId),
				eq(tasks.tokenHash, sha256(call.token)),
				eq(tasks.leaseHash, sha256(lease)),
				sql`${tasks.status} in ('running', 'cancelled')`,
			),
		)
		.returning({ status: tasks.status, jobId: tasks.jobId });

	if (!task) throw notYours();

	deps.announce(task.jobId);

	return { cancel: task.status === "cancelled" };
}

const withoutExtension = (name: string) => name.replace(/\.[^.]{1,10}$/, "") || "file";

/** The task and its input, for a worker that still holds the lease and has a result. */
async function runningTask(tx: Transaction, call: TaskCall, { lease, size }: Output) {
	const task = await lockTask(tx, call);
	requireLease(task, lease);

	if (task.status !== "running") throw notYours();
	if (size > limitsFor(task.queue).outputBytes) {
		throw new AppError("BAD_REQUEST", "The result is over the size limit.");
	}

	const [source] = await tx.select().from(files).where(eq(files.id, task.inputFileId));

	if (!source) throw notYours();

	return { task, source };
}

/**
 * Each call gets its own storage key, so a late worker cannot overwrite the result. The
 * storage is asked outside the transactions: a slow one must not hold locks.
 */
export async function startOutput(deps: GatewayDeps, call: TaskCall, input: unknown) {
	const output = parseInput(OutputInput, input);
	const id = randomUUID();
	const { task } = await deps.db.transaction((tx) => runningTask(tx, call, output));
	const storageKey = `result/${task.departmentId}/${id}`;
	const uploadId = await deps.storage.startUpload(storageKey);

	try {
		await deps.db.transaction((tx) =>
			recordOutput(tx, call, output, { id, storageKey, uploadId }),
		);
	} catch (error) {
		await deps.storage.abortUpload(storageKey, uploadId);

		throw error;
	}

	const parts = await deps.storage.partUrls("worker", storageKey, uploadId, output.size);

	return { partBytes: parts[0]?.size ?? 0, parts };
}

async function recordOutput(
	tx: Transaction,
	call: TaskCall,
	output: Output,
	upload: { id: string; storageKey: string; uploadId: string },
): Promise<void> {
	const { task, source } = await runningTask(tx, call, output);

	// An upload that an earlier lease or call began. The Dispatcher deletes what is there.
	if (task.resultFileId) {
		await tx
			.update(files)
			.set({ expiresAt: new Date(0) })
			.where(and(eq(files.id, task.resultFileId), eq(files.status, "uploading")));
	}

	const format = resultFormat(source.format, task.targetFormat);
	await tx.insert(files).values({
		...upload,
		departmentId: task.departmentId,
		ownerId: source.ownerId,
		serviceAccountId: source.serviceAccountId,
		kind: "result",
		status: "uploading",
		name: `${withoutExtension(source.name)}.${format}`,
		format,
		size: output.size,
		expiresAt: new Date(Date.now() + 24 * 60 * 60_000),
	});
	await tx.update(tasks).set({ resultFileId: upload.id }).where(eq(tasks.id, task.id));
}

type Output = typeof OutputInput.infer;
type Finish = typeof FinishInput.infer;

/** Done before the transaction, because joining 20 GB of parts can take a while. */
async function joinResult(deps: GatewayDeps, call: TaskCall, finish: Finish): Promise<void> {
	const [row] = await deps.db
		.select({ task: tasks, file: files })
		.from(tasks)
		.innerJoin(files, eq(files.id, tasks.resultFileId))
		.where(eq(tasks.id, call.taskId));

	if (!row) throw new AppError("BAD_REQUEST", "Nothing was uploaded.");

	requireLease(row.task, finish.lease);

	if (row.file.status === "ready") return;
	if (!row.file.uploadId || finish.parts?.length !== partSizes(row.file.size).length) {
		throw new AppError("BAD_REQUEST", "Some parts are missing.");
	}

	await deps.storage.finishUpload(row.file.storageKey, row.file.uploadId, finish.parts);

	if ((await deps.storage.size(row.file.storageKey)) !== row.file.size) {
		throw new AppError("BAD_REQUEST", "The size of the result does not match.");
	}
}

async function complete(tx: Transaction, task: TaskRow): Promise<void> {
	const [job] = await tx.select().from(jobs).where(eq(jobs.id, task.jobId));

	if (!job || !task.resultFileId) throw notYours();

	const now = new Date();
	await tx
		.update(files)
		.set({
			status: "ready",
			uploadId: null,
			// A date in the past means that its owner has deleted it already.
			expiresAt: sql`case when ${files.expiresAt} < now() then ${files.expiresAt}
				else now() + make_interval(hours => ${job.keepHours}::int) end`,
		})
		.where(eq(files.id, task.resultFileId));
	await tx
		.update(tasks)
		.set({ status: "completed", progress: 100, finishedAt: now, errorCode: null })
		.where(eq(tasks.id, task.id));

	const [result] = await tx.select().from(files).where(eq(files.id, task.resultFileId));
	const [source] = await tx.select().from(files).where(eq(files.id, task.inputFileId));
	await recordEvent(tx, {
		departmentId: task.departmentId,
		jobId: task.jobId,
		type: "task.completed",
		data: {
			jobId: task.jobId,
			taskId: task.id,
			status: "completed",
			resultFileId: task.resultFileId,
			sourceFormat: source?.format,
			targetFormat: task.targetFormat,
			links: {
				job: `/api/v1/jobs/${task.jobId}`,
				result: `/api/v1/files/${task.resultFileId}/content`,
			},
			fileNames: { input: source?.name, result: result?.name },
		},
	});
	await finishJobIfDone(tx, task.jobId, { completed: 1 });
}

async function quarantine(tx: Transaction, call: TaskCall, task: TaskRow): Promise<void> {
	count("paperwasp_infected_files_total");
	await tx.update(files).set({ status: "quarantined" }).where(eq(files.id, task.inputFileId));
	await writeAudit(
		tx,
		{ actor: null, requestId: call.requestId },
		{
			action: "file.quarantined",
			result: "refused",
			departmentId: task.departmentId,
			target: { type: "file", id: task.inputFileId },
			detail: { taskId: task.id },
		},
	);
}

/** The worker is not trusted to know that scanning is on. */
async function requireVerdict(
	{ db }: GatewayDeps,
	{ taskId }: TaskCall,
	scan: string | null | undefined,
): Promise<void> {
	if (scan) return;

	const [task] = await db
		.select({ departmentId: tasks.departmentId })
		.from(tasks)
		.where(eq(tasks.id, taskId));
	const { virusScan } = await effectiveSettings(db, task?.departmentId ?? null);

	if (virusScan) throw new AppError("BAD_REQUEST", "The input was not scanned.");
}

/** Records the outcome once. Repeating the call after a lost answer changes nothing. */
export async function finishTask(deps: GatewayDeps, call: TaskCall, input: unknown) {
	const finish = parseInput(FinishInput, input);

	if (finish.outcome === "completed") await requireVerdict(deps, call, finish.scan);
	if (finish.outcome === "completed") await joinResult(deps, call, finish);

	const jobId = await deps.db.transaction(async (tx) => {
		const task = await lockTask(tx, call);
		requireLease(task, finish.lease);

		if (["completed", "failed", "waiting"].includes(task.status)) return task.jobId;

		await tx
			.update(taskAttempts)
			.set({
				outcome: task.status === "cancelled" ? "cancelled" : finish.outcome,
				finishedAt: new Date(),
				errorCode: finish.errorCode ?? null,
				detail: finish.detail?.slice(-4_000) ?? null,
				cpuMillis: finish.cpuMillis,
			})
			.where(and(eq(taskAttempts.taskId, task.id), isNull(taskAttempts.outcome)));

		if (finish.scan && finish.outcome !== "infected") {
			await tx
				.update(files)
				.set({ scannedWith: finish.scan, scannedAt: new Date() })
				.where(eq(files.id, task.inputFileId));
		}
		if (task.status === "cancelled") return task.jobId;

		count("paperwasp_task_attempts_total", { family: task.family, outcome: finish.outcome });

		if (finish.outcome === "completed") {
			await complete(tx, task);

			return task.jobId;
		}
		if (finish.outcome === "infected") await quarantine(tx, call, task);

		await retryOrFail(tx, task, {
			errorCode: finish.errorCode ?? "converter_failed",
			mayRetry: finish.outcome === "failed",
		});

		return task.jobId;
	});

	deps.announce(jobId);

	return {};
}
