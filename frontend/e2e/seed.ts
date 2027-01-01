/**
 * Fills a database of its own with a believable organisation. Run with Bun. Conversions are
 * written straight into the tables, because the tests run without workers.
 */
import { randomUUID } from "node:crypto";
import { SQL } from "bun";
import {
	APPROVALS,
	AUDIT_EVENT,
	DEPARTMENTS,
	FAILED_TASK,
	JOBS,
	PEOPLE,
	RESULT_FILE,
	ROLES,
	WEBHOOKS,
} from "./people.ts";

const url = process.env.DATABASE_URL ?? "";
// It deletes everything, so it only ever touches a database made for this.
if (!/_(web|e2e)$/.test(new URL(url).pathname)) {
	throw new Error("DATABASE_URL has to name a database that ends in _web or _e2e.");
}

const sql = new SQL(url);
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const now = Date.now();
const ago = (ms: number) => new Date(now - ms);
const text = (list: readonly string[]) => sql.array([...list], "TEXT");

/** The same numbers on every run, so that screenshots do not change. */
let state = 7;
const random = () => {
	state = (state * 16_807) % 2_147_483_647;
	return state / 2_147_483_647;
};

async function people() {
	await sql`truncate users, departments, code_challenges, approvals, setting_versions,
		converter_pauses, revoked_tokens cascade`;
	await sql`delete from roles where name not in ('Everyone', 'Administrator', 'Owner')`;
	await sql`update roles set permissions = ${text(["files.convert"])} where is_everyone`;
	for (const { id, email, name } of Object.values(PEOPLE)) {
		await sql`insert into users (id, email, name, created_at)
			values (${id}, ${email}, ${name}, ${ago(200 * DAY)})`;
	}
	for (let i = 1; i <= 60; i++) {
		await sql`insert into users (email, name, created_at, disabled_at) values
			(${`person${i}@example.com`}, ${`Person ${String(i).padStart(2, "0")}`},
			${ago((100 - i) * DAY)}, ${i % 20 === 0 ? ago(DAY) : null})`;
	}
	for (const [name, id] of [
		["Design", DEPARTMENTS.design],
		["Legal", DEPARTMENTS.legal],
		["Archive", DEPARTMENTS.archive],
	] as const) {
		await sql`insert into departments (id, name) values (${id}, ${name})`;
	}

	const { ada, grace, lin, tom, omar } = PEOPLE;
	const members: [string, string][] = [
		[DEPARTMENTS.design, ada.id],
		[DEPARTMENTS.design, lin.id],
		[DEPARTMENTS.design, tom.id],
		[DEPARTMENTS.legal, lin.id],
		[DEPARTMENTS.legal, grace.id],
		[DEPARTMENTS.archive, omar.id],
	];
	for (const [department, user] of members) {
		await sql`insert into department_members values (${department}, ${user})`;
	}
}

async function roles() {
	const lead = [
		"files.view_department",
		"files.cancel_others",
		"files.delete_others",
		"department.members",
		"department.webhooks",
		"department.service_accounts",
		"department.retention",
		"department.overrides",
		"account.api_keys",
	];
	const list: [string, string, number, string[]][] = [
		[
			ROLES.operator,
			"Operator",
			500_000,
			[
				"operation.view_queues",
				"operation.retry_tasks",
				"operation.pause_converters",
				"operation.view_errors",
				"usage.view",
			],
		],
		[ROLES.departmentLead, "Department lead", 499_999, lead],
		[ROLES.auditor, "Auditor", 499_998, ["audit.view_all", "audit.export", "people.view"]],
		[ROLES.keyMaker, "API user", 499_997, ["account.api_keys"]],
	];
	for (const [id, name, position, permissions] of list) {
		await sql`insert into roles (id, name, position, is_everyone, permissions)
			values (${id}, ${name}, ${position}, false, ${text(permissions)})`;
	}

	const [owner] = await sql`select id from roles where name = 'Owner'`;
	const { ada, grace, lin, omar } = PEOPLE;
	for (const [user, role] of [
		[ada.id, owner.id],
		[grace.id, owner.id],
		[lin.id, ROLES.departmentLead],
		[omar.id, ROLES.operator],
	]) {
		await sql`insert into user_roles values (${user}, ${role})`;
	}
	await sql`insert into department_overrides (department_id, role_id, allow, deny)
		values (${DEPARTMENTS.legal}, ${ROLES.departmentLead}, ${text([])}, ${text(["files.delete_others"])})`;
}

interface Task {
	name: string;
	to: string;
	status: "waiting" | "running" | "completed" | "failed" | "cancelled";
	progress?: number;
	error?: string;
	detail?: string;
	id?: string;
	resultId?: string;
}

const FAMILIES: Record<string, string> = {
	heic: "image",
	png: "image",
	jpg: "image",
	mov: "media",
	wav: "media",
	csv: "data",
	epub: "ebook",
};
const FORMATS: Record<string, string> = { jpg: "jpeg" };

async function file(values: {
	id?: string;
	owner: string;
	department: string;
	kind: string;
	name: string;
	format: string;
	size: number;
	at: Date;
	expires: Date | null;
}) {
	const id = values.id ?? randomUUID();
	await sql`insert into files (id, department_id, owner_id, kind, status, name, format, size,
		storage_key, created_at, expires_at, scanned_at) values (${id}, ${values.department}, ${values.owner},
		${values.kind}, 'ready', ${values.name}, ${values.format}, ${values.size},
		${`seed/${id}`}, ${values.at}, ${values.expires}, ${values.at})`;

	return id;
}

async function task(
	jobId: string,
	item: Task,
	{ owner, department, at }: { owner: string; department: string; at: Date },
) {
	const ending = item.name.split(".").at(-1) ?? "";
	const size = Math.round(200_000 + random() * 6_000_000);
	const later = new Date(at.getTime() + 40_000);
	const isOver = item.status !== "waiting" && item.status !== "running";
	const common = { owner, department, at };
	const input = await file({
		...common,
		kind: "input",
		name: item.name,
		format: FORMATS[ending] ?? ending,
		size,
		expires: isOver ? new Date(now + 20 * HOUR) : null,
	});
	const result =
		item.status === "completed"
			? await file({
					...common,
					...(item.resultId && { id: item.resultId }),
					kind: "result",
					name: item.name.replace(/\.\w+$/, `.${item.to === "jpeg" ? "jpg" : item.to}`),
					format: item.to,
					size: Math.round(size * 0.6),
					expires: new Date(later.getTime() + 7 * DAY),
				})
			: null;
	const id = item.id ?? randomUUID();
	const family = FAMILIES[ending] ?? "document";
	const tries = item.status === "failed" ? 3 : item.status === "waiting" ? 0 : 1;
	await sql`insert into tasks (id, job_id, department_id, input_file_id, result_file_id, family,
		queue, target_format, options, status, attempt, available_at, progress, error_code, created_at,
		finished_at) values (${id}, ${jobId}, ${department}, ${input}, ${result}, ${family}, ${family},
		${item.to}, '{}', ${item.status}, ${tries}, ${at}, ${item.progress ?? 0}, ${item.error ?? null},
		${at}, ${isOver ? later : null})`;
	for (let attempt = 1; attempt <= tries && isOver; attempt++) {
		await sql`insert into task_attempts (task_id, department_id, attempt, worker_id, started_at,
			finished_at, outcome, error_code, detail, cpu_millis) values (${id}, ${department}, ${attempt},
			${`${family}-worker-${attempt}`}, ${new Date(at.getTime() + attempt * 9_000)},
			${new Date(at.getTime() + attempt * 9_000 + 4_200)}, ${item.error ? "failed" : "completed"},
			${item.error ?? null}, ${item.detail ?? null}, 3900)`;
	}
}

async function job(id: string, owner: string, department: string, age: number, tasks: Task[]) {
	const count = (...statuses: string[]) =>
		tasks.filter(({ status }) => statuses.includes(status)).length;
	const [failed, stopped] = [count("failed"), count("cancelled")];
	const isActive = count("waiting", "running") > 0;
	const status = isActive ? "active" : stopped ? "cancelled" : failed ? "failed" : "completed";
	const at = ago(age);
	await sql`insert into jobs (id, department_id, created_by_id, status, task_count, completed_count,
		failed_count, cancelled_count, keep_hours, request_hash, created_at, finished_at) values (${id},
		${department}, ${owner}, ${status}, ${tasks.length}, ${count("completed")}, ${failed}, ${stopped},
		168, 'seed', ${at}, ${isActive ? null : new Date(at.getTime() + 50_000)})`;
	for (const item of tasks) await task(id, item, { owner, department, at });
}

async function conversions() {
	const { tom, lin, grace } = PEOPLE;
	const { design, legal } = DEPARTMENTS;
	await job(
		JOBS.running,
		tom.id,
		design,
		45_000,
		Array.from(
			{ length: 40 },
			(_, i): Task => ({
				name: `Offer ${String(i + 1).padStart(2, "0")}.docx`,
				to: "pdf",
				status: i < 23 ? "completed" : i < 27 ? "running" : "waiting",
				...(i >= 23 && i < 27 && { progress: 20 * (i - 22) }),
			}),
		),
	);
	await job(JOBS.finished, tom.id, design, 6 * DAY, [
		{ name: "Team photo.heic", to: "jpeg", status: "completed", resultId: RESULT_FILE },
	]);
	await job(JOBS.mixed, tom.id, design, 26 * HOUR, [
		{ name: "Contract.docx", to: "pdf", status: "completed" },
		{ name: "Prices 2026.xlsx", to: "pdf", status: "completed" },
		{ name: "Old letter.doc", to: "pdf", status: "failed", error: "encrypted_input" },
	]);
	await job(JOBS.failed, tom.id, design, 3 * HOUR, [
		{
			id: FAILED_TASK,
			name: "Site plan.pptx",
			to: "pdf",
			status: "failed",
			error: "converter_failed",
			detail: "soffice: exit code 77\nError: source file could not be loaded",
		},
	]);
	await job(JOBS.stopped, tom.id, design, 2 * DAY, [
		{ name: "Interview.mov", to: "mp4", status: "cancelled" },
	]);
	for (let i = 1; i <= 60; i++) {
		await job(randomUUID(), i % 4 ? tom.id : lin.id, design, (7 + i) * DAY, [
			{ name: `Scan ${String(i).padStart(3, "0")}.png`, to: "jpeg", status: "completed" },
		]);
	}
	await job(randomUUID(), grace.id, legal, 5 * HOUR, [
		{
			name: "Judgment.pdf",
			to: "txt",
			status: "failed",
			error: "timeout",
			detail: "killed after 300 s",
		},
	]);
}

async function usage() {
	const pairs: [string, string, number][] = [
		["docx", "pdf", 9],
		["heic", "jpeg", 6],
		["xlsx", "pdf", 4],
		["png", "jpeg", 3],
		["pptx", "pdf", 2],
		["mov", "mp4", 1],
		["wav", "mp3", 1],
		["csv", "json", 1],
	];
	const errors = [
		"converter_failed",
		"converter_failed",
		"timeout",
		"encrypted_input",
		"invalid_input",
	];
	const callers: [string, string][] = [
		[PEOPLE.tom.id, DEPARTMENTS.design],
		[PEOPLE.lin.id, DEPARTMENTS.design],
		[PEOPLE.lin.id, DEPARTMENTS.legal],
		[PEOPLE.grace.id, DEPARTMENTS.legal],
	];
	const rows = [];
	const firstHour = Math.floor((now - 75 * DAY) / HOUR) * HOUR;
	for (let at = firstHour; at <= now; at += HOUR) {
		const date = new Date(at);
		const isWork =
			date.getUTCDay() % 6 !== 0 && date.getUTCHours() >= 7 && date.getUTCHours() <= 17;
		if (random() > (isWork ? 0.75 : 0.04)) continue;
		const [caller, department] = callers[Math.floor(random() * callers.length)] ?? [];
		for (const [source, target, weight] of pairs) {
			const tasks = Math.floor(random() * weight * 2);
			if (tasks === 0) continue;
			const size = source === "mov" ? 90_000_000 : 1_800_000;
			const common = {
				hour: date,
				department_id: department,
				caller_id: caller,
				is_service: false,
				source_format: source,
				target_format: target,
			};
			rows.push({
				...common,
				outcome: "completed",
				error_code: "",
				tasks,
				input_bytes: tasks * size,
				output_bytes: Math.round(tasks * size * 0.6),
				cpu_millis: tasks * 4_100,
				wait_millis: tasks * 2_300,
				started: tasks,
				started_soon: Math.ceil(tasks * 0.95),
			});
			if (random() < 0.12) {
				rows.push({
					...common,
					outcome: "failed",
					error_code: errors[Math.floor(random() * errors.length)],
					tasks: 1,
					input_bytes: size,
					output_bytes: 0,
					cpu_millis: 9_000,
					wait_millis: 4_000,
					started: 1,
					started_soon: 1,
				});
			}
		}
	}
	for (let i = 0; i < rows.length; i += 500)
		await sql`insert into usage_hours ${sql(rows.slice(i, i + 500))}`;
	const names = Object.values(DEPARTMENTS);
	for (let day = 75; day >= 0; day--) {
		for (const [i, department] of names.entries()) {
			// Grows by the day and drops at the weekend, when old files expire.
			const week = ((75 - day) % 7) / 7;
			const bytes = Math.round((3 - i) * 8e9 * (1 + (75 - day) / 90 + week / 5));
			await sql`insert into storage_days values (${ago(day * DAY)
				.toISOString()
				.slice(0, 10)},
				${department}, ${Math.round(bytes / 2_400_000)}, ${bytes})`;
		}
	}
}

async function webhooks() {
	const { design } = DEPARTMENTS;
	await sql`insert into webhook_endpoints (id, department_id, kind, name, encrypted_url, host, events,
		failing_since) values
		(${WEBHOOKS.working}, ${design}, 'webhook', 'Document archive', 'x', 'archive.example.com',
			${text(["job.completed", "job.failed"])}, null),
		(${WEBHOOKS.failing}, ${design}, 'discord', 'Channel #conversions', 'x', 'discord.com',
			${text(["job.failed"])}, ${ago(5 * HOUR)})`;
	for (let i = 0; i < 6; i++) {
		const [event] = await sql`insert into events (department_id, job_id, type, data) values
			(${design}, ${JOBS.mixed}, 'job.failed', '{}') returning id`;
		const isLost = i === 1;
		await sql`insert into deliveries (event_id, endpoint_id, department_id, status, attempts,
			last_status_code, created_at, finished_at) values (${event.id},
			${i % 2 ? WEBHOOKS.failing : WEBHOOKS.working}, ${design}, ${isLost ? "failed" : "delivered"},
			${isLost ? 8 : 1}, ${isLost ? 404 : 200}, ${ago(i * 7 * HOUR)}, ${ago(i * 7 * HOUR)})`;
	}
}

async function oversight() {
	const { ada, grace, tom, lin } = PEOPLE;
	await sql`insert into converter_pauses values ('media', 'New video converter is being installed',
		${grace.id}, ${ago(2 * HOUR)})`;
	for (let i = 0; i < 9; i++) {
		await sql`insert into setting_versions (values, reason, changed_by_id, created_at) values
			(${{ resultKeepHours: 168 + i * 24 }}, ${`Asked for by the works council, step ${i + 1}`},
			${ada.id}, ${ago((9 - i) * 9 * DAY)})`;
	}
	await sql`insert into approvals (id, action, input, reason, status, requested_by_id, decided_by_id,
		decision_reason, created_at, decided_at, expires_at) values
		(${APPROVALS.role}, 'role.update', ${{ roleId: ROLES.auditor, permissions: ["audit.view_all", "audit.export", "people.view", "approvals.decide"] }},
			'Internal audit decides from January', 'pending', ${grace.id}, null, null, ${ago(20 * HOUR)}, null, ${new Date(now + 6 * DAY)}),
		(${APPROVALS.file}, 'file.open_others', ${{ fileId: RESULT_FILE, departmentId: DEPARTMENTS.design }}, 'Data protection request 2026-118',
			'pending', ${grace.id}, null, null, ${ago(HOUR)}, null, ${new Date(now + 6.9 * DAY)}),
		(${APPROVALS.decided}, 'settings.change', ${{ set: { resultKeepHours: 48 } }}, 'Save space', 'refused',
			${ada.id}, ${grace.id}, 'People need a week', ${ago(9 * DAY)}, ${ago(8 * DAY)}, ${ago(2 * DAY)})`;
	const events: [string, string, string, string | null, string | null, string | null, object][] =
		[
			[
				"file.download_link_issued",
				"allowed",
				tom.id,
				"file",
				RESULT_FILE,
				DEPARTMENTS.design,
				{},
			],
			[
				"file.open_others",
				"refused",
				lin.id,
				"file",
				RESULT_FILE,
				DEPARTMENTS.design,
				{ permission: "files.open_others" },
			],
			[
				"person.roles_changed",
				"allowed",
				ada.id,
				"user",
				lin.id,
				null,
				{ from: [], to: [ROLES.departmentLead], reason: "Leads Design", sessionsEnded: 1 },
			],
			[
				"converter.paused",
				"allowed",
				grace.id,
				"converter_family",
				"media",
				null,
				{ reason: "New video converter" },
			],
			[
				"job.created",
				"allowed",
				tom.id,
				"job",
				JOBS.failed,
				DEPARTMENTS.design,
				{ tasks: 1 },
			],
		];
	await sql`insert into audit_events (id, request_id, actor_id, action, result, target_type, target_id,
		department_id, detail, address) values (${AUDIT_EVENT}, 'seed', ${tom.id}, 'file.download_link_issued',
		'allowed', 'file', ${RESULT_FILE}, ${DEPARTMENTS.design}, '{}', '10.1.4.20') on conflict do nothing`;
	for (const [i, [action, result, actor, type, target, department, detail]] of events.entries()) {
		await sql`insert into audit_events (at, request_id, actor_id, action, result, target_type, target_id,
			department_id, detail, address) values (${ago(i * 3 * HOUR)}, ${`seed-${i}`}, ${actor}, ${action},
			${result}, ${type}, ${target}, ${department}, ${detail}, '10.1.4.20')`;
	}
}

for (const step of [people, roles, conversions, usage, webhooks, oversight]) await step();
await sql.end();
