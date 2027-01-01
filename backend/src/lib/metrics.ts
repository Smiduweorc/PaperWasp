import type { Pool } from "pg";
import { env } from "../config/env";
import type { Logger } from "./logger";

/** Every metric this code has. `serveMetrics` prints those that the process uses. */
const METRICS = {
	paperwasp_http_request_seconds: ["histogram", "Time to answer, by route and status."],
	paperwasp_task_attempts_total: ["counter", "Attempts that ended, by family and outcome."],
	paperwasp_tasks_ended_total: ["counter", "Tasks that are over for good, by outcome."],
	paperwasp_tasks_released_total: ["counter", "Tasks handed to RabbitMQ, by queue."],
	paperwasp_lost_messages_total: ["counter", "Tasks sent again, as RabbitMQ lost them."],
	paperwasp_tasks: ["gauge", "Tasks that are not over, by queue and status."],
	paperwasp_oldest_waiting_task_seconds: ["gauge", "Age of the oldest waiting task, by queue."],
	paperwasp_round_failures_total: ["counter", "Dispatcher rounds that failed, by kind of work."],
	paperwasp_overdue_file_seconds: ["gauge", "How long the oldest file is past its time."],
	paperwasp_infected_files_total: ["counter", "Uploads in which a scan found something."],
	paperwasp_sign_ins_refused_total: ["counter", "Wrong codes, by whether the attempt exists."],
	paperwasp_expiry_failures_total: ["counter", "Files past their time that were not deleted."],
	paperwasp_deliveries_total: ["counter", "Attempts to send a webhook or message, by outcome."],
	paperwasp_audit_seals_total: ["counter", "Batches of audit events sealed."],
	paperwasp_audit_unsealed_seconds: ["gauge", "Age of the oldest audit event without a seal."],
	paperwasp_database_connections: ["gauge", "Connections in this process's pool, by state."],
} as const;

type Name = keyof typeof METRICS;
/** From fixed lists in this code. Never an id, a name, an address or anything a caller sent. */
type Labels = Record<string, string | number>;
type Sample = readonly [Labels, number];

const BUCKETS = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];

const counters = new Map<Name, Map<string, number>>();
const histograms = new Map<Name, Map<string, { sum: number; buckets: number[] }>>();
const gauges = new Map<Name, () => readonly Sample[] | Promise<readonly Sample[]>>();

/** A JSON string escapes quotes, backslashes and line ends as Prometheus wants them. */
const textOf = (labels: Labels) =>
	Object.entries(labels)
		.map(([name, value]) => `${name}=${JSON.stringify(String(value))}`)
		.join(",");

function seriesOf<T>(all: Map<Name, Map<string, T>>, name: Name): Map<string, T> {
	const series = all.get(name) ?? new Map<string, T>();
	all.set(name, series);

	return series;
}

/** Call it with 0 at the start, or an alert on the increase misses the first one. */
export function count(name: Name, labels: Labels = {}, by = 1): void {
	const series = seriesOf(counters, name);
	const key = textOf(labels);
	series.set(key, (series.get(key) ?? 0) + by);
}

export function observe(name: Name, labels: Labels, seconds: number): void {
	const series = seriesOf(histograms, name);
	const key = textOf(labels);
	// One more than BUCKETS, for everything slower.
	const seen = series.get(key) ?? { sum: 0, buckets: Array(BUCKETS.length + 1).fill(0) };
	const slot = BUCKETS.findIndex((limit) => seconds <= limit);
	const index = slot === -1 ? BUCKETS.length : slot;
	seen.buckets[index] = (seen.buckets[index] ?? 0) + 1;
	seen.sum += seconds;
	series.set(key, seen);
}

/** Read on every scrape. */
export function gauge(
	name: Name,
	read: () => readonly Sample[] | Promise<readonly Sample[]>,
): void {
	gauges.set(name, read);
}

export const observeRequest = (route: string, method: string, status: number, startedAt: number) =>
	observe(
		"paperwasp_http_request_seconds",
		{ route, method, status },
		(performance.now() - startedAt) / 1_000,
	);

const line = (name: string, labels: string, value: number) =>
	`${name}${labels && `{${labels}}`} ${value}\n`;

function histogramLines(name: Name): string {
	let text = "";

	for (const [labels, { sum, buckets }] of histograms.get(name) ?? []) {
		let total = 0;
		buckets.forEach((inBucket, index) => {
			total += inBucket;
			text += line(`${name}_bucket`, `${labels},le="${BUCKETS[index] ?? "+Inf"}"`, total);
		});
		text += line(`${name}_sum`, labels, sum) + line(`${name}_count`, labels, total);
	}

	return text;
}

async function linesOf(name: Name, log: Pick<Logger, "warn">): Promise<string> {
	const counted = [...(counters.get(name) ?? [])].map(([labels, value]) =>
		line(name, labels, value),
	);

	try {
		const read = (await gauges.get(name)?.()) ?? [];
		const now = read.map(([labels, value]) => line(name, textOf(labels), value));

		return [...counted, ...now].join("") + histogramLines(name);
	} catch (err) {
		// Left out when unknown, because 0 would look healthy. An alert covers a missing value.
		log.warn({ event: "metrics.unreadable", metric: name, err }, "a metric cannot be read");

		return "";
	}
}

export async function exposition(log: Pick<Logger, "warn">): Promise<string> {
	const parts = await Promise.all(
		(Object.keys(METRICS) as Name[]).map(async (name) => {
			const [type, help] = METRICS[name];
			const lines = await linesOf(name, log);

			return lines && `# HELP ${name} ${help}\n# TYPE ${name} ${type}\n${lines}`;
		}),
	);

	return parts.join("");
}

/**
 * /metrics, /health and /ready on METRICS_PORT, which must not be public. /ready fails
 * without PostgreSQL. /health does not, because a restart would not bring it back.
 */
export function serveMetrics(pool: Pool, log: Logger): void {
	gauge("paperwasp_database_connections", () => [
		[{ state: "busy" }, pool.totalCount - pool.idleCount],
		[{ state: "idle" }, pool.idleCount],
		[{ state: "wanted" }, pool.waitingCount],
	]);

	try {
		listen(pool, log);
	} catch (err) {
		if (env.NODE_ENV === "production") throw err;

		// In development all processes share one .env, and only the first gets the port.
		log.warn({ event: "metrics.no_port", err }, "no metrics from this process");
	}
}

function listen(pool: Pool, log: Logger): void {
	Bun.serve({
		port: env.METRICS_PORT,
		routes: {
			"/health": () => new Response("ok\n"),
			"/ready": () =>
				pool.query("select 1").then(
					() => new Response("ok\n"),
					() => new Response("PostgreSQL does not answer\n", { status: 503 }),
				),
			"/metrics": async () =>
				new Response(await exposition(log), {
					headers: { "content-type": "text/plain; version=0.0.4; charset=utf-8" },
				}),
		},
		fetch: () => new Response("Not found\n", { status: 404 }),
	});
}
