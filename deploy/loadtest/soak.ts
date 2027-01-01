/**
 * Keeps a backlog of every conversion going for hours, kills workers and RabbitMQ meanwhile, and
 * fails unless every accepted job ends with all of its files converted.
 *
 *   BULK_DEPARTMENT=... BULK_KEY=... SMALL_DEPARTMENT=... SMALL_KEY=... \
 *   bun deploy/loadtest/soak.ts --url https://app.example.com --hours 3 --kill
 *
 * --files is a folder with one file per format, named like png.png, and the list of conversions
 * pairs.json. Put larger files there for a realistic load. --kill stops containers of the Compose
 * installation in --compose, so never use it on one that people work with. A key needs
 * "files.convert".
 */
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";

const { values: options } = parseArgs({
	options: {
		url: { type: "string" },
		files: { type: "string", default: "worker/internal/e2e/fixtures" },
		compose: { type: "string", default: "deploy/compose" },
		hours: { type: "string", default: "3" },
		backlog: { type: "string", default: "60" },
		families: { type: "string", default: "image,document,media,ebook,data" },
		kill: { type: "boolean", default: false },
		"kill-every": { type: "string", default: "180" },
		drain: { type: "string", default: "30" },
	},
});

const TASKS_PER_JOB = 20;
const SMALL_EVERY_MS = 10_000;
const POLL_MS = 1_000;
const REPORT_EVERY_MS = 60_000;
/** Longer than the minute after which RabbitMQ gives up on a silent consumer. */
const DOWN_SECONDS = { worker: [0, 20], rabbitmq: [5, 90] } as const;

interface Pair {
	family: string;
	from: string;
	to: string;
}
interface Department {
	id: string;
	key: string;
}
interface Job {
	id: string;
	status: string;
	createdAt: string;
	finishedAt: string | null;
	taskCount: number;
	completedCount: number;
	failedCount: number;
	cancelledCount: number;
}
interface Task {
	status: string;
	errorCode: string | null;
	inputName: string;
	targetFormat: string;
	resultFileId: string | null;
}

function given(value: string | undefined, name: string): string {
	if (!value) throw new Error(`Set ${name}. The top of this file has an example.`);

	return value;
}

const url = given(options.url, "--url");
const department = (prefix: string): Department => ({
	id: given(process.env[`${prefix}_DEPARTMENT`], `${prefix}_DEPARTMENT`),
	key: given(process.env[`${prefix}_KEY`], `${prefix}_KEY`),
});
const bulk = department("BULK");
const small = department("SMALL");
const families = options.families.split(",");
const pairs = ((await Bun.file(`${options.files}/pairs.json`).json()) as Pair[]).filter(
	({ family }) => families.includes(family),
);
const startedAt = Date.now();
const submitUntil = startedAt + Number(options.hours) * 60 * 60_000;
const giveUpAt = submitUntil + Number(options.drain) * 60_000;

const print = (line: string) =>
	process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${line}\n`);
const between = (low: number, high: number) => low + Math.random() * (high - low);

async function call<T>(who: Department, path: string, init: RequestInit = {}): Promise<T> {
	const response = await fetch(`${url}/api/v1${path}`, {
		...init,
		headers: {
			authorization: `Bearer ${who.key}`,
			"content-type": "application/json",
			...init.headers,
		},
		signal: AbortSignal.timeout(30_000),
	});

	if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);

	return (await response.json()) as T;
}

async function upload(who: Department, format: string): Promise<string> {
	const name = `${format}.${format}`;
	const file = Bun.file(`${options.files}/${name}`);
	const { id, parts } = await call<{
		id: string;
		parts: { number: number; size: number; url: string }[];
	}>(who, "/uploads", {
		method: "POST",
		body: JSON.stringify({ departmentId: who.id, name, size: file.size }),
	});
	const done: { number: number; etag: string }[] = [];
	let from = 0;

	for (const { number, size, url: target } of parts) {
		const answer = await fetch(target, { method: "PUT", body: file.slice(from, from + size) });
		const etag = answer.headers.get("etag");

		if (!answer.ok || !etag) throw new Error(`${name}, part ${number}: ${answer.status}`);

		done.push({ number, etag });
		from += size;
	}

	await call(who, `/uploads/${id}/complete`, {
		method: "POST",
		body: JSON.stringify({ parts: done }),
	});

	return id;
}

async function uploadAll(who: Department): Promise<Map<string, string>> {
	const files = new Map<string, string>();
	for (const format of new Set(pairs.map(({ from }) => from))) {
		files.set(format, await upload(who, format));
	}

	return files;
}

const counts = { submitted: 0, completed: 0, failed: 0, requestErrors: 0 };
const problems = new Map<string, number>();
const note = (problem: string) => problems.set(problem, (problems.get(problem) ?? 0) + 1);

/** Repeats a request until it is answered. The key keeps a repeated one from making two jobs. */
async function submit(who: Department, tasks: object[]): Promise<Job> {
	const key = randomUUID();

	for (;;) {
		try {
			return await call<Job>(who, "/jobs", {
				method: "POST",
				headers: { "idempotency-key": key },
				// The shortest time, so that hours of results do not fill the disk.
				body: JSON.stringify({ departmentId: who.id, tasks, keepHours: 1 }),
			});
		} catch (error) {
			counts.requestErrors++;
			if (Date.now() > giveUpAt) throw error;
			await Bun.sleep(POLL_MS);
		}
	}
}

async function finished(who: Department, id: string): Promise<Job | undefined> {
	while (Date.now() < giveUpAt) {
		const job = await call<Job>(who, `/jobs/${id}`).catch(() => undefined);

		if (job && job.status !== "active") return job;

		await Bun.sleep(POLL_MS);
	}

	return undefined;
}

async function checkResult(who: Department, { resultFileId, inputName, targetFormat }: Task) {
	const response = await fetch(`${url}/api/v1/files/${resultFileId}/content`, {
		headers: { authorization: `Bearer ${who.key}` },
		signal: AbortSignal.timeout(60_000),
	});
	const { byteLength } = await response.arrayBuffer();

	if (!response.ok || byteLength === 0) {
		note(`download ${inputName} to ${targetFormat}: ${response.status}, ${byteLength} bytes`);
	}
}

/** Follows one job to its end and compares it with what was asked for. */
async function follow(who: Department, job: Job, size: number): Promise<number | undefined> {
	const done = await finished(who, job.id);

	if (!done) {
		note("job never ended");
		return undefined;
	}

	const tasks = await call<Task[]>(who, `/jobs/${job.id}/tasks?limit=100`);
	const completed = tasks.filter(({ status }) => status === "completed");
	counts.completed += completed.length;
	counts.failed += tasks.length - completed.length;
	if (tasks.length !== size || done.completedCount !== completed.length) {
		note(
			`job ${job.id}: ${size} asked, ${tasks.length} listed, ${done.completedCount} counted`,
		);
	}
	for (const task of tasks) {
		if (task.status !== "completed") {
			note(`${task.inputName} to ${task.targetFormat}: ${task.status} ${task.errorCode}`);
		}
	}
	const sample = completed[Math.floor(Math.random() * completed.length)];
	if (sample) await checkResult(who, sample).catch((error) => note(`download: ${error}`));

	return (Date.parse(done.finishedAt ?? "") - Date.parse(done.createdAt)) / 1_000;
}

/** Goes through all conversions in a random order, then again, so that each gets its turn. */
function* endless(): Generator<Pair, never> {
	for (;;) yield* pairs.toSorted(() => Math.random() - 0.5);
}

async function keepBacklog(files: Map<string, string>): Promise<void> {
	const next = endless();
	const running = new Set<Promise<unknown>>();

	while (Date.now() < submitUntil) {
		if (running.size * TASKS_PER_JOB >= Number(options.backlog)) await Promise.race(running);

		const tasks = Array.from({ length: TASKS_PER_JOB }, () => {
			const { from, to } = next.next().value;
			return { fileId: files.get(from), to };
		});
		const job = await submit(bulk, tasks);
		counts.submitted += tasks.length;
		const following = follow(bulk, job, tasks.length).finally(() => running.delete(following));
		running.add(following);
	}

	await Promise.all(running);
}

const smallSeconds: { seconds: number; disturbed: boolean }[] = [];
const outages: { from: number; until: number }[] = [];

/** One PNG to JPEG at a time from another department, which the batch must not hold up. */
async function keepAsking(files: Map<string, string>): Promise<void> {
	const running: Promise<void>[] = [];

	while (Date.now() < submitUntil) {
		const job = await submit(small, [{ fileId: files.get("png"), to: "jpeg" }]);
		counts.submitted++;
		running.push(
			follow(small, job, 1).then((seconds) => {
				if (seconds === undefined) return;
				const from = Date.parse(job.createdAt);
				const disturbed = outages.some(
					(one) => one.from < from + seconds * 1_000 && one.until > from,
				);
				smallSeconds.push({ seconds, disturbed });
			}),
		);
		await Bun.sleep(SMALL_EVERY_MS);
	}

	await Promise.all(running);
}

async function compose(...args: string[]): Promise<void> {
	const run = Bun.spawn(["docker", "compose", ...args], {
		cwd: options.compose,
		stdout: "ignore",
		stderr: "pipe",
	});

	if ((await run.exited) !== 0) throw new Error(await new Response(run.stderr).text());
}

const SETTLE_MS = 60_000;

/** Every second victim is RabbitMQ. SIGKILL, so that nothing is handed over first. */
async function keepKilling(): Promise<void> {
	const workers = families.map((family) => `worker-${family}`);

	for (let round = 0; ; round++) {
		await Bun.sleep(Number(options["kill-every"]) * 1_000 * between(0.7, 1.3));
		if (Date.now() > submitUntil) return;

		const isBroker = round % 2 === 1;
		const victim = isBroker ? "rabbitmq" : (workers[(round / 2) % workers.length] ?? "");
		const [low, high] = DOWN_SECONDS[isBroker ? "rabbitmq" : "worker"];
		const seconds = Math.round(between(low, high));
		const outage = { from: Date.now(), until: Number.POSITIVE_INFINITY };
		outages.push(outage);
		await compose("kill", "--signal", "KILL", victim);
		print(`killed ${victim}, back in ${seconds} s`);
		await Bun.sleep(seconds * 1_000);
		await compose("start", victim);
		outage.until = Date.now() + SETTLE_MS;
	}
}

function summary(name: string, seconds: number[]): void {
	const sorted = seconds.toSorted((a, b) => a - b);
	const at = (share: number) => (sorted[Math.ceil(share * sorted.length) - 1] ?? 0).toFixed(1);
	print(`${name}: median ${at(0.5)} s, 95% ${at(0.95)} s, slowest ${at(1)} s (${sorted.length})`);
}

const [bulkFiles, smallFiles] = [await uploadAll(bulk), await uploadAll(small)];
print(`${pairs.length} conversions, ${options.hours} hours, backlog of ${options.backlog}`);
const report = setInterval(() => {
	const minutes = (Date.now() - startedAt) / 60_000;
	print(
		`${counts.submitted} submitted, ${counts.completed} done, ${counts.failed} failed, ${(counts.completed / minutes).toFixed(0)} a minute, ${counts.requestErrors} requests repeated`,
	);
}, REPORT_EVERY_MS);
const killing = options.kill ? keepKilling() : undefined;
await Promise.all([keepBacklog(bulkFiles), keepAsking(smallFiles)]);
await killing;
clearInterval(report);

print(`${outages.length} kills`);
const calm = smallSeconds.filter(({ disturbed }) => !disturbed).map(({ seconds }) => seconds);
const rough = smallSeconds.filter(({ disturbed }) => disturbed).map(({ seconds }) => seconds);
summary("Single file, nothing down", calm);
summary("Single file, during or within a minute of an outage", rough);
print(`${counts.submitted} submitted, ${counts.completed} done, ${counts.failed} failed`);
for (const [problem, times] of problems) print(`${times} x ${problem}`);
process.exit(problems.size === 0 && counts.completed === counts.submitted ? 0 : 1);
