import { and, asc, desc, eq, isNotNull, or, sql } from "drizzle-orm";
import { authorize } from "../auth/authorize";
import type { FAMILIES } from "../conversions/catalogue";
import {
	converterPauses,
	departments,
	files,
	jobs,
	taskAttempts,
	tasks,
	webhookEndpoints,
} from "../db/schema";
import { AppError, parseInput } from "../lib/errors";
import { PauseInput, RetryInput, SearchTasksInput, TaskInput } from "../models/operation";
import { writeAudit } from "./audit.service";
import type { ServiceCtx } from "./context";
import { withPeople } from "./job.service";

/** The numbers an operator looks at first. The hour covers finished tasks only. */
export async function overview(ctx: ServiceCtx) {
	await authorize(ctx, "operation.view_queues");

	const { rows } = (await ctx.db.execute(sql`
		select f.family,
			(select count(*)::int from tasks where family = f.family and status = 'waiting') as waiting,
			(select count(*)::int from tasks where family = f.family and status = 'queued') as queued,
			(select count(*)::int from tasks where family = f.family and status = 'running') as running,
			(select extract(epoch from now() - min(available_at))::int from tasks
				where family = f.family and status in ('waiting', 'queued') and available_at <= now()) as "oldestSeconds",
			(select count(*)::int from tasks where family = f.family and status = 'completed'
				and finished_at > now() - interval '1 hour') as "completedLastHour",
			(select count(*)::int from tasks where family = f.family and status = 'failed'
				and finished_at > now() - interval '1 hour') as "failedLastHour"
		from unnest(enum_range(null::converter_family)) as f(family)`)) as unknown as {
		rows: {
			family: (typeof FAMILIES)[number];
			waiting: number;
			queued: number;
			running: number;
			oldestSeconds: number | null;
			completedLastHour: number;
			failedLastHour: number;
		}[];
	};
	const pauses = await ctx.db.select().from(converterPauses);
	const failing = await ctx.db
		.select({
			id: departments.id,
			name: departments.name,
			endpoints: sql<number>`count(*)::int`,
		})
		.from(webhookEndpoints)
		.innerJoin(departments, eq(departments.id, webhookEndpoints.departmentId))
		.where(isNotNull(webhookEndpoints.failingSince))
		.groupBy(departments.id)
		.orderBy(asc(departments.name));

	return {
		families: rows.map((row) => ({
			...row,
			pause: pauses.find((pause) => pause.family === row.family) ?? null,
		})),
		failingEndpoints: failing.reduce((sum, { endpoints }) => sum + endpoints, 0),
		failingDepartments: failing.map(({ id, name }) => ({ id, name })),
	};
}

export async function searchTasks(ctx: ServiceCtx, input: unknown) {
	const { id, status, family, limit = 50, cursor } = parseInput(SearchTasksInput, input);

	await authorize(ctx, "operation.view_queues");

	const rows = await ctx.db
		.select({
			id: tasks.id,
			jobId: tasks.jobId,
			departmentId: tasks.departmentId,
			department: departments.name,
			family: tasks.family,
			sourceFormat: files.format,
			targetFormat: tasks.targetFormat,
			size: files.size,
			status: tasks.status,
			attempt: tasks.attempt,
			errorCode: tasks.errorCode,
			inputFileId: tasks.inputFileId,
			resultFileId: tasks.resultFileId,
			createdAt: tasks.createdAt,
			finishedAt: tasks.finishedAt,
			createdById: jobs.createdById,
			serviceAccountId: jobs.serviceAccountId,
		})
		.from(tasks)
		.innerJoin(jobs, eq(jobs.id, tasks.jobId))
		.innerJoin(files, eq(files.id, tasks.inputFileId))
		.innerJoin(departments, eq(departments.id, tasks.departmentId))
		.where(
			and(
				id
					? or(
							eq(tasks.id, id),
							eq(tasks.jobId, id),
							eq(tasks.inputFileId, id),
							eq(tasks.resultFileId, id),
							eq(tasks.departmentId, id),
							eq(jobs.createdById, id),
							eq(jobs.serviceAccountId, id),
						)
					: undefined,
				status ? eq(tasks.status, status) : undefined,
				family ? eq(tasks.family, family) : undefined,
				cursor
					? sql`(${tasks.createdAt}, ${tasks.id}) < (select c.created_at, c.id from tasks c where c.id = ${cursor})`
					: undefined,
			),
		)
		.orderBy(desc(tasks.createdAt), desc(tasks.id))
		.limit(limit);

	return withPeople(ctx.db, rows);
}

/** What each attempt did, with the converter's own words. */
export async function taskHistory(ctx: ServiceCtx, input: unknown) {
	const { id } = parseInput(TaskInput, input);

	await authorize(ctx, "operation.view_errors");

	return ctx.db
		.select()
		.from(taskAttempts)
		.where(eq(taskAttempts.taskId, id))
		.orderBy(asc(taskAttempts.startedAt))
		.limit(100);
}

/** Starts a failed task over with three new attempts. */
export async function retryTask(ctx: ServiceCtx, input: unknown): Promise<void> {
	const { id, reason } = parseInput(RetryInput, input);

	await authorize(ctx, "operation.retry_tasks");

	await ctx.db.transaction(async (tx) => {
		const [found] = await tx.select().from(tasks).where(eq(tasks.id, id));

		if (!found) throw new AppError("NOT_FOUND", "There is no such task.");

		await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, found.jobId)).for("update");
		const [task] = await tx.select().from(tasks).where(eq(tasks.id, id)).for("update");
		const [file] = await tx
			.select()
			.from(files)
			.where(eq(files.id, found.inputFileId))
			.for("update");

		if (task?.status !== "failed")
			throw new AppError("CONFLICT", "Only failed tasks can be retried.");
		if (file?.status !== "ready" || (file.expiresAt && file.expiresAt <= new Date())) {
			throw new AppError("CONFLICT", "The input file is gone.");
		}

		await tx.update(files).set({ expiresAt: null }).where(eq(files.id, file.id));
		await tx
			.update(tasks)
			.set({
				status: "waiting",
				errorCode: null,
				finishedAt: null,
				availableAt: new Date(),
				forgivenAttempts: task.attempt,
			})
			.where(eq(tasks.id, id));
		await tx
			.update(jobs)
			.set({ status: "active", finishedAt: null, failedCount: sql`${jobs.failedCount} - 1` })
			.where(eq(jobs.id, task.jobId));
		await writeAudit(tx, ctx, {
			action: "task.retried",
			departmentId: task.departmentId,
			target: { type: "task", id },
			detail: { reason, error: task.errorCode },
		});
	});
}

/** Tasks already with a worker go on; no new ones are released. */
export async function pauseFamily(ctx: ServiceCtx, input: unknown): Promise<void> {
	const { family, reason } = parseInput(PauseInput, input);
	const actor = await authorize(ctx, "operation.pause_converters");

	await ctx.db.transaction(async (tx) => {
		const paused = await tx
			.insert(converterPauses)
			.values({ family, reason, pausedById: actor.id })
			.onConflictDoNothing()
			.returning();

		if (paused.length === 0) throw new AppError("CONFLICT", "It is already paused.");

		await writeAudit(tx, ctx, {
			action: "converter.paused",
			target: { type: "converter_family", id: family },
			detail: { reason },
		});
	});
}

export async function resumeFamily(ctx: ServiceCtx, input: unknown): Promise<void> {
	const { family, reason } = parseInput(PauseInput, input);

	await authorize(ctx, "operation.pause_converters");

	await ctx.db.transaction(async (tx) => {
		const resumed = await tx
			.delete(converterPauses)
			.where(eq(converterPauses.family, family))
			.returning();

		if (resumed.length === 0) throw new AppError("CONFLICT", "It is not paused.");

		await writeAudit(tx, ctx, {
			action: "converter.resumed",
			target: { type: "converter_family", id: family },
			detail: { reason },
		});
	});
}
