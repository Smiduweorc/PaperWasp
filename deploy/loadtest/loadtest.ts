/**
 * One department submits a large batch, and another single files while it runs. Fails when
 * 95% of the single files are not done within the goal.
 *
 *   BULK_DEPARTMENT=... BULK_KEY=... SMALL_DEPARTMENT=... SMALL_KEY=... \
 *   bun deploy/loadtest/loadtest.ts --url https://app.example.com --file photo.png --to jpeg
 *
 * Uses the REST API only, so it runs from any machine with Bun. A key needs "files.convert".
 */
import { basename } from "node:path";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
	options: {
		url: { type: "string" },
		file: { type: "string" },
		to: { type: "string", default: "jpeg" },
		bulk: { type: "string", default: "1000" },
		small: { type: "string", default: "40" },
		goal: { type: "string", default: "10" },
		minutes: { type: "string", default: "30" },
	},
});

const TASKS_PER_JOB = 1_000;
const POLL_MS = 200;
const SMALL_EVERY_MS = 1_000;
const deadline = Date.now() + Number(options.minutes) * 60_000;

function given(value: string | undefined, name: string): string {
	if (!value) throw new Error(`Set ${name}. The top of this file has an example.`);

	return value;
}

const url = given(options.url, "--url");
const file = Bun.file(given(options.file, "--file"));
const bulk = department("BULK");
const small = department("SMALL");

function department(prefix: string) {
	return {
		id: given(process.env[`${prefix}_DEPARTMENT`], `${prefix}_DEPARTMENT`),
		key: given(process.env[`${prefix}_KEY`], `${prefix}_KEY`),
	};
}
type Department = ReturnType<typeof department>;

interface Job {
	id: string;
	status: string;
	createdAt: string;
	finishedAt: string | null;
	completedCount: number;
	failedCount: number;
}

async function call<T>(who: Department, path: string, body?: object): Promise<T> {
	const response = await fetch(`${url}/api/v1${path}`, {
		method: body ? "POST" : "GET",
		headers: { authorization: `Bearer ${who.key}`, "content-type": "application/json" },
		body: body && JSON.stringify(body),
		signal: AbortSignal.timeout(30_000),
	});

	if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);

	return (await response.json()) as T;
}

async function upload(who: Department): Promise<string> {
	const { id, parts } = await call<{
		id: string;
		parts: { number: number; size: number; url: string }[];
	}>(who, "/uploads", {
		departmentId: who.id,
		name: basename(options.file ?? ""),
		size: file.size,
	});
	const done: { number: number; etag: string }[] = [];
	let from = 0;

	for (const { number, size, url: target } of parts) {
		const body = file.slice(from, from + size);
		const response = await fetch(target, { method: "PUT", body });
		const etag = response.headers.get("etag");

		if (!response.ok || !etag) throw new Error(`Part ${number}: ${response.status}`);

		done.push({ number, etag });
		from += size;
	}

	await call(who, `/uploads/${id}/complete`, { parts: done });

	return id;
}

const accepted: number[] = [];

async function submit(who: Department, fileId: string, count: number): Promise<Job> {
	const startedAt = performance.now();
	const task = { fileId, to: options.to };
	const job = await call<Job>(who, "/jobs", {
		departmentId: who.id,
		tasks: Array(count).fill(task),
	});
	accepted.push((performance.now() - startedAt) / 1_000);

	return job;
}

async function finished(who: Department, id: string): Promise<Job> {
	while (Date.now() < deadline) {
		// A failed poll changes nothing, so the test can run while you stop parts of the system.
		const job = await call<Job>(who, `/jobs/${id}`).catch(() => undefined);

		if (job && job.status !== "active") return job;

		await Bun.sleep(POLL_MS);
	}

	throw new Error(`Job ${id} is not done after ${options.minutes} minutes`);
}

/** By the server's clock, so that the pause between two polls does not count. */
const secondsOf = (job: Job) =>
	(Date.parse(job.finishedAt ?? "") - Date.parse(job.createdAt)) / 1_000;

function summary(name: string, seconds: number[]): number {
	const sorted = seconds.toSorted((a, b) => a - b);
	const at = (share: number) => sorted[Math.ceil(share * sorted.length) - 1] ?? Number.NaN;
	const shown = [at(0.5), at(0.95), at(1)].map((value) => `${value.toFixed(2)} s`);
	print(`${name}: median ${shown[0]}, 95% ${shown[1]}, slowest ${shown[2]} (${sorted.length})`);

	return at(0.95);
}

const print = (line: string) => process.stdout.write(`${line}\n`);

const [bulkFile, smallFile] = await Promise.all([upload(bulk), upload(small)]);
summary("Alone, no other work", [
	secondsOf(await finished(small, (await submit(small, smallFile, 1)).id)),
]);

const bulkJobs: Job[] = [];
for (let left = Number(options.bulk); left > 0; left -= TASKS_PER_JOB) {
	bulkJobs.push(await submit(bulk, bulkFile, Math.min(left, TASKS_PER_JOB)));
}
print(`Batch of ${options.bulk} submitted`);

const waiting: Promise<Job>[] = [];
for (let sent = 0; sent < Number(options.small); sent++) {
	const { id } = await submit(small, smallFile, 1);
	waiting.push(finished(small, id));
	await Bun.sleep(SMALL_EVERY_MS);
}
const smallDone = await Promise.all(waiting);
// The last single file must have met the batch, or this measured nothing.
const [lastBatch] = await Promise.all(
	bulkJobs.slice(-1).map(({ id }) => call<Job>(bulk, `/jobs/${id}`)),
);
const overlapped = lastBatch?.status === "active";
const bulkDone = await Promise.all(bulkJobs.map(({ id }) => finished(bulk, id)));

const all = [...bulkDone, ...smallDone];
const from = Math.min(...bulkDone.map((job) => Date.parse(job.createdAt)));
const until = Math.max(...bulkDone.map((job) => Date.parse(job.finishedAt ?? "")));
const completed = all.reduce((sum, job) => sum + job.completedCount, 0);
const failed = all.reduce((sum, job) => sum + job.failedCount, 0);

summary("Accepting a job", accepted);
summary("Batch, submitted to done", bulkDone.map(secondsOf));
const slowest = summary("Single file, submitted to done", smallDone.map(secondsOf));
print(
	`${completed} done, ${failed} failed, ${((completed * 1_000) / (until - from)).toFixed(2)} a second`,
);

if (!overlapped) print("The batch ended before the last single file: use a larger --bulk");
if (slowest > Number(options.goal)) print(`Missed the goal of ${options.goal} s`);
process.exit(overlapped && failed === 0 && slowest <= Number(options.goal) ? 0 : 1);
