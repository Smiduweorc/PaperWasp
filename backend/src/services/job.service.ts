import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import { authorizeCaller, callerCan, type Owner, owns, refuse } from "../auth/authorize";
import type { Transaction } from "../auth/revocation";
import { findConversion, queueFor } from "../conversions/catalogue";
import { events, files, jobs, serviceAccounts, tasks, users } from "../db/schema";
import { finishJobIfDone } from "../jobs/progress";
import { AppError, parseInput } from "../lib/errors";
import { sha256 } from "../lib/secrets";
import {
	CancelJobInput,
	CreateJobCall,
	JobParams,
	ListJobsInput,
	ListTasksInput,
} from "../models/files";
import { effectiveSettings, type Settings } from "../settings/settings";
import { writeAudit } from "./audit.service";
import type { ServiceCtx } from "./context";

type JobRow = typeof jobs.$inferSelect;
type NewTask = (typeof CreateJobCall.infer)["tasks"][number];

const INSERT_BATCH = 500;
export const EVENTS_AT_ONCE = 100;

export function jobView(job: JobRow) {
	const { requestHash: _hash, idempotencyKey: _key, ...view } = job;

	return view;
}

/** Checks every task against the catalogue, the department's rules and the caller's files. */
async function planTasks(
	tx: Transaction,
	ctx: ServiceCtx,
	departmentId: string,
	wanted: readonly NewTask[],
	settings: Settings,
) {
	const ids = [...new Set(wanted.map((task) => task.fileId))];
	// Locked, so that none expires or is deleted before the job holds on to it.
	const found = await tx
		.select()
		.from(files)
		.where(and(inArray(files.id, ids), eq(files.departmentId, departmentId)))
		.orderBy(asc(files.id))
		.for("update");
	const byId = new Map(found.map((file) => [file.id, file]));

	return wanted.map((task, index) => {
		const problem = (text: string) => new AppError("BAD_REQUEST", `Task ${index + 1}: ${text}`);
		const file = byId.get(task.fileId);

		if (!file || !owns(ctx, file) || file.status !== "ready" || isGone(file.expiresAt)) {
			throw problem("there is no such file, or it is not uploaded yet.");
		}

		const conversion = findConversion(file.format, task.to);

		if (!conversion) throw problem(`${file.format} cannot be converted to ${task.to}.`);

		if (settings.allowedTargets && !settings.allowedTargets.includes(task.to)) {
			throw problem(`your department does not allow ${task.to}.`);
		}

		const options = task.options ?? {};
		const unknown = Object.keys(options).filter(
			(name) => !(conversion.options as readonly string[]).includes(name),
		);

		if (unknown.length > 0) throw problem(`${unknown.join(", ")} does not apply here.`);

		return {
			departmentId,
			inputFileId: file.id,
			family: conversion.family,
			queue: queueFor(conversion.family, file.size),
			targetFormat: task.to,
			options,
		};
	});
}

const isGone = (expiresAt: Date | null) => expiresAt !== null && expiresAt.getTime() <= Date.now();

async function requireRoom(
	tx: Transaction,
	departmentId: string,
	more: number,
	settings: Settings,
): Promise<void> {
	const [row] = await tx
		.select({ waiting: count() })
		.from(tasks)
		.where(and(eq(tasks.departmentId, departmentId), eq(tasks.status, "waiting")));

	if ((row?.waiting ?? 0) + more > settings.maxWaitingTasks) {
		throw new AppError(
			"RATE_LIMITED",
			"Your department has too many files waiting. Try again when some are done.",
		);
	}
}

async function earlierJob(
	tx: Transaction,
	departmentId: string,
	owner: Owner,
	idempotencyKey: string,
): Promise<JobRow | undefined> {
	const [job] = await tx
		.select()
		.from(jobs)
		.where(
			and(
				eq(jobs.departmentId, departmentId),
				eq(jobs.idempotencyKey, idempotencyKey),
				sql`coalesce(${jobs.createdById}, ${jobs.serviceAccountId}) = ${owner.ownerId ?? owner.serviceAccountId}`,
			),
		);

	return job;
}

/** Repeating a request with the same key gives the first job again, not a second one. */
function sameRequest(job: JobRow, requestHash: string) {
	if (job.requestHash !== requestHash) {
		throw new AppError("CONFLICT", "This Idempotency-Key was used for another request.");
	}

	return jobView(job);
}

/** For JSON.stringify: the same request gives the same text, in whatever order it was written. */
const sortedKeys = (_key: string, value: unknown): unknown =>
	value && typeof value === "object" && !Array.isArray(value)
		? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
		: value;

export async function createJob(ctx: ServiceCtx, input: unknown) {
	const { idempotencyKey, ...request } = parseInput(CreateJobCall, input);
	const { departmentId } = request;
	const owner = await authorizeCaller(ctx, "files.convert", departmentId);
	const requestHash = sha256(JSON.stringify(request, sortedKeys));

	return ctx.db.transaction(async (tx) => {
		if (idempotencyKey) {
			// One at a time per key, so that two copies of a request cannot both be first.
			const lock = `${owner.ownerId ?? owner.serviceAccountId}:${idempotencyKey}`;
			await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lock}, 0))`);
			const earlier = await earlierJob(tx, departmentId, owner, idempotencyKey);

			if (earlier) return sameRequest(earlier, requestHash);
		}

		const settings = await effectiveSettings(tx, departmentId);
		await requireRoom(tx, departmentId, request.tasks.length, settings);

		const planned = await planTasks(tx, ctx, departmentId, request.tasks, settings);
		const keepHours = Math.min(
			Math.max(request.keepHours ?? settings.resultKeepHours, settings.resultKeepHoursMin),
			settings.resultKeepHoursMax,
		);
		const [job] = await tx
			.insert(jobs)
			.values({
				departmentId,
				createdById: owner.ownerId,
				serviceAccountId: owner.serviceAccountId,
				taskCount: planned.length,
				keepHours,
				idempotencyKey,
				requestHash,
			})
			.returning();

		if (!job) throw new AppError("INTERNAL", "Insert returned no row");

		for (let from = 0; from < planned.length; from += INSERT_BATCH) {
			await tx.insert(tasks).values(
				planned.slice(from, from + INSERT_BATCH).map((task, index) => ({
					...task,
					jobId: job.id,
					position: from + index,
				})),
			);
		}

		// The clock starts again when the job ends.
		await tx
			.update(files)
			.set({ expiresAt: null })
			.where(inArray(files.id, [...new Set(planned.map((task) => task.inputFileId))]));
		await writeAudit(tx, ctx, {
			action: "job.created",
			departmentId,
			target: { type: "job", id: job.id },
			detail: { tasks: planned.length },
		});

		return jobView(job);
	});
}

/** A job the caller may see: their own, or any with "files.view_department". */
async function visibleJob(tx: Transaction, ctx: ServiceCtx, id: string): Promise<JobRow> {
	const [job] = await tx.select().from(jobs).where(eq(jobs.id, id));

	if (
		!job ||
		!callerCan(ctx, "files.convert", job.departmentId) ||
		!(isMine(ctx, job) || callerCan(ctx, "files.view_department", job.departmentId))
	) {
		throw new AppError("NOT_FOUND", "There is no such job.");
	}

	return job;
}

const isMine = (ctx: ServiceCtx, job: JobRow) =>
	owns(ctx, { ownerId: job.createdById, serviceAccountId: job.serviceAccountId });

export async function getJob(ctx: ServiceCtx, input: unknown) {
	const { id } = parseInput(JobParams, input);

	const [job] = await withPeople(ctx.db, [jobView(await visibleJob(ctx.db, ctx, id))]);
	if (!job) throw new AppError("INTERNAL", "A job was lost between two steps");

	return job;
}

type StartedBy = Pick<JobRow, "createdById" | "serviceAccountId">;

/** Who started each job and who stopped it, by name. Null when the account is gone. */
export async function withPeople<T extends StartedBy & { stoppedById?: string | null }>(
	db: Pick<Transaction, "select">,
	rows: readonly T[],
) {
	const idsOf = (pick: (row: T) => (string | null | undefined)[]) => [
		...new Set(rows.flatMap(pick).filter((id) => typeof id === "string")),
	];
	const people = await db
		.select({ id: users.id, name: users.name })
		.from(users)
		.where(
			inArray(
				users.id,
				idsOf((row) => [row.createdById, row.stoppedById]),
			),
		);
	const systems = await db
		.select({ id: serviceAccounts.id, name: serviceAccounts.name })
		.from(serviceAccounts)
		.where(
			inArray(
				serviceAccounts.id,
				idsOf((row) => [row.serviceAccountId]),
			),
		);
	const person = (id: string | null | undefined) => people.find((one) => one.id === id) ?? null;

	return rows.map((row) => {
		const isService = row.serviceAccountId !== null;
		const starter = isService
			? systems.find((one) => one.id === row.serviceAccountId)
			: person(row.createdById);

		return {
			...row,
			startedBy: starter ? { ...starter, isService } : null,
			stoppedBy: person(row.stoppedById),
		};
	});
}

/** What people know a job by: its first file, and what it became. */
async function withNames(ctx: ServiceCtx, rows: readonly JobRow[]) {
	if (rows.length === 0) return [];

	const ids = sql.join(
		rows.map(({ id }) => sql`${id}::uuid`),
		sql`, `,
	);
	const { rows: found } = await ctx.db.execute<{
		id: string;
		name: string;
		targets: string[];
	}>(sql`
		select j.id, f.name, array(
			select distinct t.target_format from tasks t where t.job_id = j.id order by 1
		) as targets
		from unnest(array[${ids}]) as j(id)
		cross join lateral (
			select f.name from tasks t join files f on f.id = t.input_file_id
			where t.job_id = j.id order by t.id limit 1
		) f`);
	const byId = new Map(found.map((row) => [row.id, row]));

	return (await withPeople(ctx.db, rows.map(jobView))).map((job) => ({
		...job,
		firstFileName: byId.get(job.id)?.name ?? null,
		targetFormats: byId.get(job.id)?.targets ?? [],
	}));
}

export async function listJobs(ctx: ServiceCtx, input: unknown) {
	const {
		departmentId,
		status,
		everybody,
		limit = 50,
		cursor,
	} = parseInput(ListJobsInput, input);
	const self = await authorizeCaller(ctx, "files.convert", departmentId);

	if (everybody && !callerCan(ctx, "files.view_department", departmentId)) {
		return refuse(ctx, "files.view_department", "You can only see your own jobs here.");
	}

	const rows = await ctx.db
		.select()
		.from(jobs)
		.where(
			and(
				eq(jobs.departmentId, departmentId),
				everybody
					? undefined
					: self.ownerId
						? eq(jobs.createdById, self.ownerId)
						: eq(jobs.serviceAccountId, self.serviceAccountId ?? ""),
				status ? eq(jobs.status, status) : undefined,
				cursor
					? sql`(${jobs.createdAt}, ${jobs.id}) < (select c.created_at, c.id from jobs c where c.id = ${cursor})`
					: undefined,
			),
		)
		.orderBy(desc(jobs.createdAt), desc(jobs.id))
		.limit(limit);

	return withNames(ctx, rows);
}

export async function listTasks(ctx: ServiceCtx, input: unknown) {
	const { id, limit = 100, cursor } = parseInput(ListTasksInput, input);

	await visibleJob(ctx.db, ctx, id);

	const after = (last: string | undefined) =>
		last
			? sql`(${tasks.position}, ${tasks.id}) > (select c.position, c.id from tasks c where c.id = ${last})`
			: undefined;

	return ctx.db
		.select({
			id: tasks.id,
			status: tasks.status,
			progress: tasks.progress,
			errorCode: tasks.errorCode,
			inputFileId: tasks.inputFileId,
			inputName: files.name,
			targetFormat: tasks.targetFormat,
			options: tasks.options,
			// Set while the result is still being uploaded, which is not of use to anybody.
			resultFileId: sql<
				string | null
			>`case when ${tasks.status} = 'completed' then ${tasks.resultFileId} end`,
			finishedAt: tasks.finishedAt,
		})
		.from(tasks)
		.innerJoin(files, eq(files.id, tasks.inputFileId))
		.where(and(eq(tasks.jobId, id), after(cursor)))
		.orderBy(asc(tasks.position), asc(tasks.id))
		.limit(limit);
}

/** Waiting tasks stop now; running ones at the worker's next heartbeat. */
export async function cancelJob(ctx: ServiceCtx, input: unknown) {
	const { id, reason } = parseInput(CancelJobInput, input);
	const seen = await visibleJob(ctx.db, ctx, id);

	if (!isMine(ctx, seen) && !callerCan(ctx, "files.cancel_others", seen.departmentId)) {
		return refuse(ctx, "files.cancel_others", "You can only cancel your own jobs.");
	}

	const job = await ctx.db.transaction(async (tx) => {
		// The job first, then its tasks: the same order as in finishJobIfDone.
		await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, id)).for("update");
		const stopped = await tx
			.update(tasks)
			.set({ status: "cancelled", finishedAt: new Date() })
			.where(
				and(eq(tasks.jobId, id), sql`${tasks.status} in ('waiting', 'queued', 'running')`),
			)
			.returning({ id: tasks.id });

		if (stopped.length === 0) throw new AppError("CONFLICT", "This job has already ended.");

		await writeAudit(tx, ctx, {
			action: "job.cancelled",
			departmentId: seen.departmentId,
			target: { type: "job", id },
			detail: { tasksStopped: stopped.length, reason },
		});
		await tx
			.update(jobs)
			.set({ stoppedById: ctx.actor?.id ?? ctx.service?.userId ?? null, stopReason: reason })
			.where(eq(jobs.id, id));

		return finishJobIfDone(tx, id, { cancelled: stopped.length });
	});

	return jobView(job);
}

/** What the live stream sends: the job, and its events after the given one. */
export async function jobProgress(ctx: ServiceCtx, id: string, afterEvent?: string) {
	const job = await getJob(ctx, { id });

	const news = await ctx.db
		.select({ id: events.id, type: events.type, data: events.data })
		.from(events)
		.where(
			and(
				eq(events.jobId, id),
				afterEvent
					? sql`(${events.createdAt}, ${events.id}) > (select c.created_at, c.id from events c where c.id = ${afterEvent})`
					: undefined,
			),
		)
		.orderBy(asc(events.createdAt), asc(events.id))
		.limit(EVENTS_AT_ONCE);

	return { job, news };
}
