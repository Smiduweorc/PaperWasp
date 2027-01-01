import { sql } from "drizzle-orm";
import type { Transaction } from "../auth/revocation";
import type { Database } from "../db";
import { LOCKS } from "../lib/locks";
import { START_GOAL_MS } from "../models/usage";

const HOUR_MS = 60 * 60_000;
/** After an outage, or on the first run: a few hours per transaction keeps each one short. */
const HOURS_PER_ROUND = 6;
const KEEP_DAYS = 800;

/** The first hour to count again. The one before the last is redone for late commits. */
async function firstHour(tx: Transaction): Promise<Date | null> {
	const { rows } = await tx.execute<{ first: Date | string | null }>(sql`
		select coalesce(
			(select max(hour) - interval '1 hour' from usage_hours),
			(select date_trunc('hour', min(finished_at)) from tasks)
		) as first`);
	const first = rows[0]?.first;

	return first ? new Date(first) : null;
}

/** Replaces the counts of whole hours, so counting twice gives the same numbers. */
async function countHours(tx: Transaction, from: Date, to: Date): Promise<void> {
	const [start, end] = [from.toISOString(), to.toISOString()];

	await tx.execute(sql`delete from usage_hours where hour >= ${start} and hour < ${end}`);
	await tx.execute(sql`
		insert into usage_hours (hour, department_id, caller_id, is_service, source_format,
			target_format, outcome, error_code, tasks, input_bytes, output_bytes, cpu_millis,
			wait_millis, started, started_soon)
		select date_trunc('hour', t.finished_at, 'UTC'), t.department_id,
			coalesce(j.created_by_id, j.service_account_id), j.service_account_id is not null,
			i.format, t.target_format, t.status, coalesce(t.error_code, ''), count(*),
			sum(i.size), coalesce(sum(r.size) filter (where t.status = 'completed'), 0),
			coalesce(sum(a.cpu), 0), coalesce(sum(a.wait), 0), count(a.wait),
			count(*) filter (where a.wait <= ${START_GOAL_MS}::int)
		from tasks t
		join jobs j on j.id = t.job_id
		join files i on i.id = t.input_file_id
		left join files r on r.id = t.result_file_id
		cross join lateral (
			select sum(cpu_millis) as cpu,
				(extract(epoch from min(started_at) - t.created_at) * 1000)::bigint as wait
			from task_attempts where task_id = t.id
		) a
		where t.finished_at >= ${start} and t.finished_at < ${end}
			and t.status in ('completed', 'failed', 'cancelled')
		group by 1, 2, 3, 4, 5, 6, 7, 8`);
}

/**
 * Counts the next few hours and returns where it stopped. Pass that in again: without it,
 * a quiet night would leave no row to go on from, and the count would never pass it.
 */
export async function countUsage(
	db: Database,
	{ after, now = new Date() }: { after?: Date | undefined; now?: Date } = {},
): Promise<{ countedTo: Date; upToDate: boolean } | undefined> {
	return db.transaction(async (tx) => {
		const { rows } = await tx.execute<{ mine: boolean }>(
			sql`select pg_try_advisory_xact_lock(${LOCKS.usage}) as mine`,
		);
		const stored = rows[0]?.mine ? await firstHour(tx) : null;

		if (!stored) return undefined;

		const first = Math.max(stored.getTime(), after ? after.getTime() - 2 * HOUR_MS : 0);
		const last = (Math.floor(now.getTime() / HOUR_MS) + 1) * HOUR_MS;
		const end = Math.min(first + HOURS_PER_ROUND * HOUR_MS, last);
		await countHours(tx, new Date(first), new Date(end));

		return { countedTo: new Date(end), upToDate: end === last };
	});
}

/** Today's stored files per department. The last run of a day is what stays. */
export async function measureStorage(db: Database): Promise<number> {
	const { rows } = await db.execute<{ day: string }>(sql`
		insert into storage_days (day, department_id, files, bytes)
		select (now() at time zone 'UTC')::date, department_id, count(*), sum(size)
		from files where deleted_at is null group by department_id
		on conflict (day, department_id) do update
			set files = excluded.files, bytes = excluded.bytes
		returning day`);

	// A department without files is not in the list above.
	await db.execute(sql`
		update storage_days set files = 0, bytes = 0
		where day = (now() at time zone 'UTC')::date and files > 0 and not exists (
			select 1 from files f
			where f.department_id = storage_days.department_id and f.deleted_at is null)`);
	await db.execute(
		sql`delete from usage_hours where hour < now() - make_interval(days => ${KEEP_DAYS})`,
	);

	return rows.length;
}
