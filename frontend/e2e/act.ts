/**
 * Plays the workers: `bun e2e/act.ts convert|fail <job id>`. The tests run without
 * converters, so a result is a copy of its original. Run in backend/, for its settings.
 */
import { S3Client, SQL } from "bun";

const [what, jobId = ""] = process.argv.slice(2);
const url = process.env.DATABASE_URL ?? "";
if (!/_(web|e2e)$/.test(new URL(url).pathname)) {
	throw new Error("DATABASE_URL has to name a database that ends in _web or _e2e.");
}

const sql = new SQL(url);
const storage = new S3Client({
	endpoint: process.env.S3_ENDPOINT ?? "http://localhost:8343",
	region: process.env.S3_REGION ?? "us-east-1",
	bucket: process.env.S3_BUCKET ?? "paperwasp-files",
	accessKeyId: process.env.S3_ACCESS_KEY ?? "paperwasp",
	secretAccessKey: process.env.S3_SECRET_KEY ?? "paperwasp-dev-secret",
});
const isGood = what === "convert";

const tasks = await sql`select t.id, t.department_id, t.target_format, f.owner_id, f.name, f.size,
	f.storage_key from tasks t join files f on f.id = t.input_file_id
	where t.job_id = ${jobId} and t.status in ('waiting', 'queued', 'running')`;

for (const task of tasks) {
	if (!isGood) {
		await sql`update tasks set status = 'failed', attempt = 3, error_code = 'converter_failed',
			finished_at = now() where id = ${task.id}`;
		continue;
	}
	const key = `e2e/${task.id}`;
	await storage.file(key).write(await storage.file(task.storage_key).arrayBuffer());
	const name = `${task.name.replace(/\.\w+$/, "")}.${task.target_format}`;
	const [result] =
		await sql`insert into files (department_id, owner_id, kind, status, name, format,
		size, storage_key, expires_at) values (${task.department_id}, ${task.owner_id}, 'result', 'ready',
		${name}, ${task.target_format}, ${task.size}, ${key}, now() + interval '7 days') returning id`;
	await sql`update tasks set status = 'completed', attempt = 1, progress = 100,
		result_file_id = ${result.id}, finished_at = now() where id = ${task.id}`;
}

await sql`update jobs set status = ${isGood ? "completed" : "failed"}, finished_at = now(),
	completed_count = completed_count + ${isGood ? tasks.length : 0},
	failed_count = failed_count + ${isGood ? 0 : tasks.length} where id = ${jobId}`;
await sql.end();
