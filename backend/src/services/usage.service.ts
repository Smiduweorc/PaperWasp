import { type SQL, sql } from "drizzle-orm";
import { authorize } from "../auth/authorize";
import { can } from "../auth/permissions";
import { AppError, parseInput } from "../lib/errors";
import { CallersInput, StorageInput, SummaryInput, UsageRange } from "../models/usage";
import type { ServiceCtx } from "./context";

const HOUR_MS = 60 * 60_000;
const MAX_DAYS = 400;
/** Up to here a graph shows hours, above it days. */
const HOURLY_UP_TO_MS = 73 * HOUR_MS;

interface Totals {
	completed: number;
	failed: number;
	cancelled: number;
	people: number;
	services: number;
	inputBytes: number;
	outputBytes: number;
	cpuMillis: number;
	averageWaitMillis: number | null;
	startedSoonShare: number | null;
}
interface Bucket {
	at: string;
	completed: number;
	failed: number;
	cancelled: number;
	inputBytes: number;
	outputBytes: number;
	people: number;
}
interface Period {
	from: Date;
	to: Date;
}

/** The whole installation needs "usage.view"; one department, a look at its jobs is enough. */
async function mayLook(ctx: ServiceCtx, departmentId?: string): Promise<void> {
	const access = ctx.actor?.access;

	if (departmentId && access && can(access, "files.view_department", departmentId)) return;

	await authorize(ctx, "usage.view");
}

function periodOf(input: { from: string; to: string }): Period {
	const [from, to] = [new Date(input.from), new Date(input.to)];
	const length = to.getTime() - from.getTime();

	if (length <= 0 || length > MAX_DAYS * 24 * HOUR_MS) {
		throw new AppError("BAD_REQUEST", `Choose a period of at most ${MAX_DAYS} days.`);
	}

	return { from, to };
}

function within({ from, to }: Period, departmentId?: string, callerId?: string): SQL {
	return sql`hour >= ${from.toISOString()} and hour < ${to.toISOString()}
		${departmentId ? sql`and department_id = ${departmentId}` : sql``}
		${callerId ? sql`and caller_id = ${callerId}` : sql``}`;
}

// As double precision: PostgreSQL sums bigint into numeric, which arrives as text.
const COUNTS = sql`
	coalesce(sum(tasks) filter (where outcome = 'completed'), 0)::float8 as completed,
	coalesce(sum(tasks) filter (where outcome = 'failed'), 0)::float8 as failed,
	coalesce(sum(tasks) filter (where outcome = 'cancelled'), 0)::float8 as cancelled,
	(count(distinct caller_id) filter (where not is_service))::int as people,
	coalesce(sum(input_bytes), 0)::float8 as "inputBytes",
	coalesce(sum(output_bytes), 0)::float8 as "outputBytes"`;

async function totalsOf(ctx: ServiceCtx, where: SQL): Promise<Totals> {
	const { rows } = await ctx.db.execute<Totals & Record<string, unknown>>(sql`
		select ${COUNTS},
			(count(distinct caller_id) filter (where is_service))::int as services,
			coalesce(sum(cpu_millis), 0)::float8 as "cpuMillis",
			(sum(wait_millis) / nullif(sum(started), 0))::float8 as "averageWaitMillis",
			(sum(started_soon)::float8 / nullif(sum(started), 0)) as "startedSoonShare"
		from usage_hours where ${where}`);
	const [totals] = rows;

	if (!totals) throw new AppError("INTERNAL", "A sum returned no row");

	return totals;
}

/** Every bucket of the period, also the empty ones, on the caller's own days. */
async function seriesOf(
	ctx: ServiceCtx,
	where: SQL,
	{ from, to }: Period,
	{ bucket, timeZone }: { bucket: "hour" | "day"; timeZone: string },
): Promise<Bucket[]> {
	const { rows } = await ctx.db.execute<Bucket & Record<string, unknown>>(sql`
		with counted as (
			select date_trunc(${bucket}, hour, ${timeZone}) as at, ${COUNTS}
			from usage_hours where ${where} group by 1
		)
		select to_char(s.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as at,
			coalesce(completed, 0) as completed, coalesce(failed, 0) as failed,
			coalesce(cancelled, 0) as cancelled, coalesce("inputBytes", 0) as "inputBytes",
			coalesce("outputBytes", 0) as "outputBytes", coalesce(people, 0) as people
		from generate_series(
			date_trunc(${bucket}, ${from.toISOString()}::timestamptz, ${timeZone}),
			${to.toISOString()}::timestamptz - interval '1 microsecond',
			${`1 ${bucket}`}::interval, ${timeZone}
		) as s(at)
		left join counted on counted.at = s.at
		order by s.at`);

	return rows;
}

async function detailsOf(ctx: ServiceCtx, where: SQL, timeZone: string) {
	const formats = await ctx.db.execute<{
		source: string;
		target: string;
		tasks: number;
		failed: number;
	}>(sql`
		select source_format as source, target_format as target, sum(tasks)::float8 as tasks,
			coalesce(sum(tasks) filter (where outcome = 'failed'), 0)::float8 as failed
		from usage_hours where ${where} group by 1, 2 order by 3 desc, 1, 2 limit 15`);
	const errors = await ctx.db.execute<{ code: string; tasks: number }>(sql`
		select error_code as code, sum(tasks)::float8 as tasks from usage_hours
		where ${where} and outcome = 'failed' group by 1 order by 2 desc, 1`);
	const busyHours = await ctx.db.execute<{ weekday: number; hour: number; tasks: number }>(sql`
		select extract(isodow from hour at time zone ${timeZone})::int as weekday,
			extract(hour from hour at time zone ${timeZone})::int as hour,
			sum(tasks)::float8 as tasks
		from usage_hours where ${where} group by 1, 2 order by 1, 2`);

	return { formats: formats.rows, errors: errors.rows, busyHours: busyHours.rows };
}

export async function usageSummary(ctx: ServiceCtx, input: unknown) {
	const { departmentId, callerId, timeZone, ...range } = parseInput(SummaryInput, input);

	await mayLook(ctx, departmentId);

	const period = periodOf(range);
	const length = period.to.getTime() - period.from.getTime();
	const before = { from: new Date(period.from.getTime() - length), to: period.from };
	const where = within(period, departmentId, callerId);
	const bucket = length <= HOURLY_UP_TO_MS ? "hour" : "day";

	return {
		bucket,
		totals: await totalsOf(ctx, where),
		previous: await totalsOf(ctx, within(before, departmentId, callerId)),
		series: await seriesOf(ctx, where, period, { bucket, timeZone }),
		...(await detailsOf(ctx, where, timeZone)),
	};
}

const SORTS = {
	tasks: sql`tasks`,
	failed: sql`failed`,
	inputBytes: sql`"inputBytes"`,
	cpuMillis: sql`"cpuMillis"`,
};

/** People and systems, those who used it most first. */
export async function usageByCaller(ctx: ServiceCtx, input: unknown) {
	const {
		departmentId,
		sort = "tasks",
		offset = 0,
		limit = 50,
		...range
	} = parseInput(CallersInput, input);

	await mayLook(ctx, departmentId);

	const { rows } = await ctx.db.execute<{
		callerId: string;
		isService: boolean;
		name: string | null;
		email: string | null;
		tasks: number;
		failed: number;
		inputBytes: number;
		outputBytes: number;
		cpuMillis: number;
		lastHour: string;
	}>(sql`
		select c.*, coalesce(u.name, s.name) as name, u.email from (
			select caller_id as "callerId", is_service as "isService",
				sum(tasks)::float8 as tasks,
				coalesce(sum(tasks) filter (where outcome = 'failed'), 0)::float8 as failed,
				sum(input_bytes)::float8 as "inputBytes", sum(output_bytes)::float8 as "outputBytes",
				sum(cpu_millis)::float8 as "cpuMillis",
				to_char(max(hour) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as "lastHour"
			from usage_hours where ${within(periodOf(range), departmentId)} group by 1, 2
			order by ${SORTS[sort]} desc, 1 limit ${limit} offset ${offset}
		) c
		left join users u on u.id = c."callerId"
		left join service_accounts s on s.id = c."callerId"
		order by ${SORTS[sort]} desc, "callerId"`);

	return rows;
}

export async function usageByDepartment(ctx: ServiceCtx, input: unknown) {
	const period = periodOf(parseInput(UsageRange, input));

	await authorize(ctx, "usage.view");

	const { rows } = await ctx.db.execute<{
		departmentId: string;
		name: string;
		tasks: number;
		failed: number;
		people: number;
		inputBytes: number;
		cpuMillis: number;
		storedBytes: number;
		storedFiles: number;
	}>(sql`
		select d.id as "departmentId", d.name, coalesce(u.tasks, 0) as tasks,
			coalesce(u.failed, 0) as failed, coalesce(u.people, 0) as people,
			coalesce(u."inputBytes", 0) as "inputBytes", coalesce(u."cpuMillis", 0) as "cpuMillis",
			coalesce(s.bytes, 0)::float8 as "storedBytes", coalesce(s.files, 0) as "storedFiles"
		from departments d
		left join (
			select department_id, sum(tasks)::float8 as tasks,
				coalesce(sum(tasks) filter (where outcome = 'failed'), 0)::float8 as failed,
				(count(distinct caller_id) filter (where not is_service))::int as people,
				sum(input_bytes)::float8 as "inputBytes", sum(cpu_millis)::float8 as "cpuMillis"
			from usage_hours where ${within(period)} group by 1
		) u on u.department_id = d.id
		left join lateral (
			select bytes, files from storage_days
			where department_id = d.id and day >= current_date - 1 order by day desc limit 1
		) s on true
		order by tasks desc, d.name`);

	return rows;
}

export async function storageOverTime(ctx: ServiceCtx, input: unknown) {
	const { departmentId, ...range } = parseInput(StorageInput, input);
	const { from, to } = periodOf(range);

	await mayLook(ctx, departmentId);

	const { rows } = await ctx.db.execute<{ day: string; bytes: number; files: number }>(sql`
		select day::text, sum(bytes)::float8 as bytes, sum(files)::float8 as files
		from storage_days
		where day >= ${from.toISOString()}::timestamptz::date
			and day <= ${to.toISOString()}::timestamptz::date
			${departmentId ? sql`and department_id = ${departmentId}` : sql``}
		group by day order by day`);

	return rows;
}
