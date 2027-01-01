import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { Database } from "../db";
import { departments, files } from "../db/schema";
import { deleteWhere } from "../lib/deleteWhere";
import type { Logger } from "../lib/logger";
import { count } from "../lib/metrics";
import type { Storage } from "../lib/storage";
import { outlived } from "../settings/retention";
import { effectiveSettings, type Settings } from "../settings/settings";

const BATCH = 200;
const MARK_BATCH = 5_000;
const PARALLEL = 20;
const AGAIN_AFTER_MINUTES = 10;
/** So many batches without one success: the storage is down. */
const FAILED_BATCHES = 5;
const DAY_MS = 24 * 60 * 60_000;
const EVENT_DAYS = 30;
/** Each takes its tasks along, up to a thousand. */
const JOBS_AT_ONCE = 100;

type FileRow = typeof files.$inferSelect;

async function removeBytes(db: Database, storage: Storage, file: FileRow): Promise<void> {
	if (file.uploadId) await storage.abortUpload(file.storageKey, file.uploadId);

	await storage.remove(file.storageKey);
	// The bytes first: a crash here means a second try, not a file nobody deletes.
	await db
		.update(files)
		.set({ status: "deleted", deletedAt: new Date(), uploadId: null })
		.where(eq(files.id, file.id));
}

/**
 * Deletes files past their time, and uploads that were never finished, until none is left.
 * One that fails is set aside for ten minutes, so it holds up no other.
 */
export async function expireFiles(db: Database, storage: Storage, log: Logger): Promise<number> {
	let removed = 0;
	let failedBatches = 0;

	while (failedBatches < FAILED_BATCHES) {
		const due = await db
			.select()
			.from(files)
			.where(
				and(
					lt(files.expiresAt, new Date()),
					isNull(files.deletedAt),
					or(isNull(files.deleteAgainAt), lt(files.deleteAgainAt, new Date())),
				),
			)
			.orderBy(asc(files.expiresAt), asc(files.id))
			.limit(BATCH);
		const failures = await removeAll(db, storage, due);

		removed += due.length - failures.length;
		if (failures.length > 0) {
			count("paperwasp_expiry_failures_total", {}, failures.length);
			log.error(
				{ event: "expiry.failed", err: failures[0]?.reason },
				"files were not deleted",
			);
			await setAside(
				db,
				failures.map(({ id }) => id),
			);
		}
		if (due.length < BATCH) break;

		failedBatches = failures.length === due.length ? failedBatches + 1 : 0;
	}

	return removed;
}

const setAside = (db: Database, ids: string[]) =>
	db
		.update(files)
		.set({ deleteAgainAt: sql`now() + make_interval(mins => ${AGAIN_AFTER_MINUTES})` })
		.where(inArray(files.id, ids));

/** Returns which could not be deleted, and why. */
async function removeAll(db: Database, storage: Storage, due: FileRow[]) {
	const failures: { id: string; reason: unknown }[] = [];

	for (let from = 0; from < due.length; from += PARALLEL) {
		await Promise.all(
			due.slice(from, from + PARALLEL).map((file) =>
				removeBytes(db, storage, file).catch((reason: unknown) => {
					failures.push({ id: file.id, reason });
				}),
			),
		);
	}

	return failures;
}

/** Seconds since the oldest file here should have been deleted. */
export async function overdueSeconds(db: Database): Promise<number> {
	const { rows } = await db.execute<{ late: number }>(sql`
		select coalesce(extract(epoch from now() - min(expires_at)), 0)::float8 as late
		from files where deleted_at is null and expires_at < now()`);

	return Number(rows[0]?.late ?? 0);
}

/** One department after another. Unreadable settings delete nothing there, and stop no other. */
async function forEachDepartment(
	db: Database,
	work: (id: string, settings: Settings) => Promise<number>,
): Promise<number> {
	const failures: unknown[] = [];
	let done = 0;

	for (const { id } of await db.select({ id: departments.id }).from(departments)) {
		try {
			done += await work(id, await effectiveSettings(db, id));
		} catch (error) {
			failures.push(error);
		}
	}

	if (failures.length > 0) throw new AggregateError(failures, "Some departments failed");

	return done;
}

/** Files kept under older, longer limits go when a department shortens them. */
export const expireOutlived = (db: Database): Promise<number> =>
	forEachDepartment(db, async (id, settings) => {
		const old = db
			.select({ id: files.id })
			.from(files)
			.where(
				and(
					eq(files.departmentId, id),
					eq(files.status, "ready"),
					gt(files.expiresAt, new Date()),
					outlived(settings),
				),
			)
			.limit(MARK_BATCH);
		const marked = await db
			.update(files)
			.set({ expiresAt: new Date() })
			.where(and(inArray(files.id, old), isNotNull(files.expiresAt)))
			.returning({ id: files.id });

		return marked.length;
	});

/** Deletes old jobs with their tasks, then the rows of files that nothing names any more. */
export const expireHistory = (db: Database): Promise<number> =>
	forEachDepartment(db, async (id, { jobHistoryDays }) => {
		const before = new Date(Date.now() - jobHistoryDays * DAY_MS).toISOString();
		const gone = await deleteWhere(
			db,
			"jobs",
			sql`department_id = ${id} and status <> 'active' and finished_at < ${before}`,
			JOBS_AT_ONCE,
		);
		await deleteWhere(
			db,
			"files",
			sql`department_id = ${id} and deleted_at < ${before}
				and not exists (select 1 from tasks where input_file_id = files.id)
				and not exists (select 1 from tasks where result_file_id = files.id)`,
		);

		return gone;
	});

export function expireEvents(db: Database): Promise<number> {
	const before = new Date(Date.now() - EVENT_DAYS * DAY_MS).toISOString();

	return deleteWhere(db, "events", sql`created_at < ${before}`);
}
