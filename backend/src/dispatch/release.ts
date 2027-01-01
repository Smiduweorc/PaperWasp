import { and, eq, inArray, sql } from "drizzle-orm";
import type { Transaction } from "../auth/revocation";
import type { Queue } from "../conversions/catalogue";
import type { Database } from "../db";
import { converterPauses, tasks } from "../db/schema";
import { LOCKS } from "../lib/locks";
import type { Logger } from "../lib/logger";
import type { Publish } from "../lib/queue";
import { randomToken, sha256 } from "../lib/secrets";
import { effectiveSettings } from "../settings/settings";

interface Released {
	id: string;
	attempt: number;
	token: string;
}

async function isPaused(tx: Transaction, queue: Queue): Promise<boolean> {
	const family = queue.replace("convert.", "").replace("-large", "");
	const rows = await tx
		.select({ family: converterPauses.family })
		.from(converterPauses)
		.where(sql`${converterPauses.family}::text = ${family}`);

	return rows.length > 0;
}

/** For each department that waits: its limit less what it has going, in any queue. */
async function roomPerDepartment(tx: Transaction, queue: Queue): Promise<Map<string, number>> {
	// Written out, because Drizzle drops the table names inside a select and the two ids
	// would then be the same column.
	const { rows: active } = (await tx.execute(sql`
		select d.id, (select count(*)::int from tasks t
			where t.department_id = d.id and t.status in ('queued', 'running')) as going
		from departments d
		where exists (select 1 from tasks t where t.department_id = d.id and t.queue = ${queue}
			and t.status = 'waiting' and t.available_at <= now())`)) as unknown as {
		rows: { id: string; going: number }[];
	};
	const room = new Map<string, number>();

	for (const { id, going } of active) {
		const { maxRunningTasks } = await effectiveSettings(tx, id);
		room.set(id, Math.max(0, maxRunningTasks - going));
	}

	return room;
}

/**
 * Takes turns: every department's oldest task first, then every department's second, and
 * so on. The lateral join reads only the first few of each, however long the backlog is.
 */
async function pick(tx: Transaction, queue: Queue, free: number): Promise<string[]> {
	const room = await roomPerDepartment(tx, queue);
	const open = [...room].filter(([, places]) => places > 0);

	if (open.length === 0) return [];

	const allowed = sql.join(
		open.map(([id, places]) => sql`(${id}::uuid, ${Math.min(places, free)}::int)`),
		sql`, `,
	);
	const { rows } = (await tx.execute(sql`
		select t.id
		from (values ${allowed}) as d (id, places)
		cross join lateral (
			select w.id, w.available_at, row_number() over (order by w.available_at, w.id) as turn
			from (
				select id, available_at from tasks
				where queue = ${queue} and department_id = d.id
					and status = 'waiting' and available_at <= now()
				order by available_at, id
				limit d.places
			) w
		) t
		order by t.turn, t.available_at, t.id
		limit ${free}`)) as unknown as { rows: { id: string }[] };

	return rows.map((row) => row.id);
}

async function markQueued(tx: Transaction, ids: readonly string[]): Promise<Released[]> {
	if (ids.length === 0) return [];

	const tokens = new Map(ids.map((id) => [id, randomToken()]));
	const values = sql.join(
		ids.map((id) => sql`(${id}::uuid, ${sha256(tokens.get(id) ?? "")})`),
		sql`, `,
	);
	const { rows } = (await tx.execute(sql`
		update tasks set status = 'queued', attempt = attempt + 1, queued_at = now(),
			token_hash = n.hash, lease_hash = null, lease_expires_at = null
		from (values ${values}) as n (id, hash)
		where tasks.id = n.id and tasks.status = 'waiting'
		returning tasks.id, tasks.attempt`)) as unknown as {
		rows: { id: string; attempt: number }[];
	};
	const attempts = new Map(rows.map((row) => [row.id, row.attempt]));

	// In the order they were picked, because `returning` keeps none.
	return ids.flatMap((id) => {
		const attempt = attempts.get(id);

		return attempt === undefined ? [] : [{ id, attempt, token: tokens.get(id) ?? "" }];
	});
}

/** Puts back what RabbitMQ did not take. All at once, so that a failure cannot leave a part. */
async function putBack(db: Database, released: readonly Released[]): Promise<void> {
	// A token belongs to one release, so a task that was sent again since is left alone.
	const hashes = released.map(({ token }) => sha256(token));
	await db
		.update(tasks)
		.set({ status: "waiting", queuedAt: null, tokenHash: null })
		.where(
			and(
				inArray(
					tasks.id,
					released.map(({ id }) => id),
				),
				inArray(tasks.tokenHash, hashes),
				eq(tasks.status, "queued"),
			),
		);
}

/**
 * Tops one queue up to `window` tasks and returns how many it sent. Rows are marked first
 * and sent after the commit: a crash in between leaves them "queued", and repair.ts finds
 * them. The other order could send a task that the database does not know about.
 */
export async function releaseTasks(
	db: Database,
	publish: Publish,
	log: Logger,
	queue: Queue,
	window: number,
): Promise<number> {
	const released = await db.transaction(async (tx) => {
		// One release at a time, over all queues, or a department could go over its limit.
		// Whoever does not get the lock skips the turn.
		const { rows } = (await tx.execute(
			sql`select pg_try_advisory_xact_lock(${LOCKS.release}) as mine`,
		)) as unknown as { rows: { mine: boolean }[] };

		if (!rows[0]?.mine || (await isPaused(tx, queue))) return [];

		const [ahead] = await tx
			.select({ queued: sql<number>`count(*)::int` })
			.from(tasks)
			.where(and(eq(tasks.queue, queue), eq(tasks.status, "queued")));
		const free = window - (ahead?.queued ?? 0);

		return free > 0 ? markQueued(tx, await pick(tx, queue, free)) : [];
	});
	const sent = await Promise.allSettled(
		released.map(({ id, attempt, token }) => publish(queue, { taskId: id, attempt, token })),
	);
	const failed = released.filter((_, index) => sent[index]?.status === "rejected");

	if (failed.length > 0) {
		await putBack(db, failed);
		log.warn(
			{ event: "release.failed", queue, count: failed.length },
			"RabbitMQ took no tasks",
		);
	}

	return released.length - failed.length;
}
