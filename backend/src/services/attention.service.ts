import { and, asc, eq, gt, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { unsealedSeconds } from "../audit/sealing";
import { requireActor } from "../auth/authorize";
import { can, type Permission } from "../auth/permissions";
import type { FAMILIES } from "../conversions/catalogue";
import { apiKeys, departments, serviceAccounts, users } from "../db/schema";
import { overdueSeconds } from "../dispatch/expire";
import { effectiveSettings } from "../settings/settings";
import type { ServiceCtx } from "./context";

type Family = (typeof FAMILIES)[number];

// The first four are the limits in deploy/monitoring/alerts.yml, so that both say the same.
const NO_WORKER_MINUTES = 5;
const LOST_MAX = 3;
const UNSEALED_SECONDS = 15 * 60;
const OVERDUE_SECONDS = 60 * 60;
const INFECTED_HOURS = 24;
const NEARLY_FULL = 0.9;
const KEY_DAYS = 14;
const KEYS_MAX = 100;

/**
 * Queues whose files were sent out while nothing in the queue runs or ends. Files that only
 * wait do not count: their department may have used up its share elsewhere.
 */
async function queuesWithoutWorker({ db }: ServiceCtx) {
	const { rows } = await db.execute<{
		queue: string;
		family: Family;
		waiting: number;
		oldestSeconds: number;
	}>(sql`
		select queue, family, count(*)::int as waiting,
			extract(epoch from now() - min(available_at))::int as "oldestSeconds"
		from tasks t
		where status in ('waiting', 'queued') and available_at <= now()
			and exists (select from tasks where queue = t.queue and status = 'queued'
				and available_at < now() - make_interval(mins => ${NO_WORKER_MINUTES}))
			and not exists (select from tasks where queue = t.queue and status = 'running'
				and lease_expires_at > now())
			and not exists (select from tasks where queue = t.queue
				and status in ('completed', 'failed')
				and finished_at > now() - make_interval(mins => ${NO_WORKER_MINUTES}))
		group by queue, family order by queue`);

	return rows;
}

async function lostWorkers({ db }: ServiceCtx) {
	const { rows } = await db.execute<{ family: Family; times: number }>(sql`
		select t.family, count(*)::int as times
		from task_attempts a join tasks t on t.id = a.task_id
		where a.outcome = 'lost' and a.finished_at > now() - interval '1 hour'
		group by t.family having count(*) > ${LOST_MAX} order by t.family`);

	return rows;
}

async function infectedFiles({ db }: ServiceCtx) {
	const { rows } = await db.execute<{ id: string; name: string; files: number }>(sql`
		select d.id, d.name, count(distinct t.input_file_id)::int as files
		from tasks t join departments d on d.id = t.department_id
		where t.error_code = 'infected'
			and t.finished_at > now() - make_interval(hours => ${INFECTED_HOURS})
		group by d.id order by d.name`);

	return rows;
}

/** One limit holds for every department. */
async function nearlyFull({ db }: ServiceCtx) {
	const { maxStoredBytes } = await effectiveSettings(db, null);
	const { rows } = await db.execute<{ id: string; name: string; bytes: number }>(sql`
		select d.id, d.name, s.bytes::float8 as bytes
		from departments d
		join lateral (
			select bytes from storage_days
			where department_id = d.id and day >= (now() at time zone 'UTC')::date - 1
			order by day desc limit 1
		) s on true
		where s.bytes >= ${Math.ceil(maxStoredBytes * NEARLY_FULL)}::bigint order by s.bytes desc`);

	return rows.map((row) => ({ ...row, maxBytes: maxStoredBytes }));
}

/** Only keys that still work, of holders who may still use them. */
async function endingKeys({ db }: ServiceCtx) {
	return db
		.select({
			id: apiKeys.id,
			name: apiKeys.name,
			expiresAt: apiKeys.expiresAt,
			departmentId: apiKeys.departmentId,
			department: departments.name,
			userId: apiKeys.userId,
			holder: sql<string>`coalesce(${users.name}, ${serviceAccounts.name})`,
		})
		.from(apiKeys)
		.innerJoin(departments, eq(departments.id, apiKeys.departmentId))
		.leftJoin(users, eq(users.id, apiKeys.userId))
		.leftJoin(serviceAccounts, eq(serviceAccounts.id, apiKeys.serviceAccountId))
		.where(
			and(
				isNull(apiKeys.revokedAt),
				gt(apiKeys.expiresAt, sql`now()`),
				lt(apiKeys.expiresAt, sql`now() + make_interval(days => ${KEY_DAYS})`),
				or(
					and(isNotNull(users.id), isNull(users.disabledAt)),
					and(isNotNull(serviceAccounts.id), isNull(serviceAccounts.disabledAt)),
				),
			),
		)
		.orderBy(asc(apiKeys.expiresAt))
		.limit(KEYS_MAX);
}

/**
 * What an administrator has to act on, apart from the queues' own numbers. Everybody gets
 * only the parts their permissions cover. It asks for no codes, because it must show up
 * before somebody thinks of looking: it says that something is wrong, never what is inside.
 */
export async function attention(ctx: ServiceCtx) {
	const { access } = requireActor(ctx.actor);
	const mayAny = (...wanted: Permission[]) => wanted.some((one) => can(access, one));
	const operates = mayAny("operation.view_queues");
	const [withoutWorker, lost, infected, overdue, unsealed, full, keys] = await Promise.all([
		operates ? queuesWithoutWorker(ctx) : [],
		operates ? lostWorkers(ctx) : [],
		operates ? infectedFiles(ctx) : [],
		operates ? overdueSeconds(ctx.db) : 0,
		operates || mayAny("audit.view_all") ? unsealedSeconds(ctx.db) : 0,
		mayAny("usage.view") ? nearlyFull(ctx) : [],
		endingKeys(ctx),
	]);

	return {
		queuesWithoutWorker: withoutWorker,
		lostWorkers: lost,
		infected,
		overdueSeconds: overdue > OVERDUE_SECONDS ? overdue : null,
		unsealedSeconds: unsealed > UNSEALED_SECONDS ? unsealed : null,
		nearlyFull: full,
		endingKeys: keys.filter(({ userId, departmentId }) =>
			userId
				? can(access, "api_keys.manage")
				: can(access, "department.service_accounts", departmentId),
		),
	};
}
