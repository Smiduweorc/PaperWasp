import { sql } from "drizzle-orm";
import { QUEUES } from "../conversions/catalogue";
import type { Database } from "../db";
import { gauge } from "../lib/metrics";

const STATUSES = ["waiting", "queued", "running"];

interface Row extends Record<string, unknown> {
	queue: string;
	status: string;
	count: number;
	age: number;
}

/** What scales the workers. Every Dispatcher reports the same, so take the max of them. */
async function readBacklog(db: Database): Promise<Row[]> {
	const { rows } = await db.execute<Row>(sql`
		select queue, status::text as status, count(*)::int as count,
			greatest(0, extract(epoch from now() - min(available_at)))::float8 as age
		from tasks where status in ('waiting', 'queued', 'running')
		group by queue, status`);

	return rows;
}

/** Prints 0 for an empty queue, because a scaler cannot tell a missing value from a fault. */
export function reportBacklog(db: Database): void {
	const perQueue = async (statuses: string[], field: "count" | "age") => {
		const rows = await readBacklog(db);

		return QUEUES.flatMap((queue) =>
			statuses.map((status) => {
				const row = rows.find((one) => one.queue === queue && one.status === status);
				const value = Number(row?.[field] ?? 0);

				const labels: Record<string, string> =
					field === "count" ? { queue, status } : { queue };

				return [labels, value] as const;
			}),
		);
	};

	gauge("paperwasp_tasks", () => perQueue(STATUSES, "count"));
	gauge("paperwasp_oldest_waiting_task_seconds", () => perQueue(["waiting"], "age"));
}
