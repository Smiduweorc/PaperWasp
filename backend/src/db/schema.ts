import { sql } from "drizzle-orm";
import {
	bigint,
	boolean,
	check,
	date,
	index,
	integer,
	jsonb,
	pgEnum,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import type { Permission } from "../auth/permissions";
import type { Surface } from "../config/surface";

const moment = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => moment("created_at").notNull().defaultNow();

export const users = pgTable(
	"users",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		/** Always lower case. */
		email: text("email").notNull(),
		name: text("name").notNull(),
		disabledAt: moment("disabled_at"),
		/** Set: this person cannot make or replace API keys, whatever their roles say. */
		apiKeysBlockedAt: moment("api_keys_blocked_at"),
		createdAt: createdAt(),
		updatedAt: moment("updated_at").notNull().defaultNow(),
	},
	(table) => [
		uniqueIndex("users_email_idx").on(table.email),
		index("users_created_at_idx").on(table.createdAt, table.id),
		check("users_email_lower", sql`${table.email} = lower(${table.email})`),
	],
);

export const roles = pgTable(
	"roles",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		name: text("name").notNull(),
		/** Higher outranks lower. Everyone is -1. */
		position: integer("position").notNull(),
		isEveryone: boolean("is_everyone").notNull().default(false),
		permissions: text("permissions").array().$type<Permission[]>().notNull(),
		createdAt: createdAt(),
	},
	(table) => [
		uniqueIndex("roles_name_idx").on(sql`lower(${table.name})`),
		uniqueIndex("roles_position_idx").on(table.position),
		uniqueIndex("roles_one_everyone_idx").on(table.isEveryone).where(sql`${table.isEveryone}`),
		check("roles_everyone_lowest", sql`${table.isEveryone} = (${table.position} = -1)`),
	],
);

export const userRoles = pgTable(
	"user_roles",
	{
		userId: uuid("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		roleId: uuid("role_id")
			.notNull()
			.references(() => roles.id, { onDelete: "cascade" }),
	},
	(table) => [
		primaryKey({ columns: [table.userId, table.roleId] }),
		index("user_roles_role_idx").on(table.roleId),
	],
);

export const departments = pgTable(
	"departments",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		name: text("name").notNull(),
		createdAt: createdAt(),
	},
	(table) => [uniqueIndex("departments_name_idx").on(sql`lower(${table.name})`)],
);

export const departmentMembers = pgTable(
	"department_members",
	{
		departmentId: uuid("department_id")
			.notNull()
			.references(() => departments.id, { onDelete: "cascade" }),
		userId: uuid("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		joinedAt: moment("joined_at").notNull().defaultNow(),
	},
	(table) => [
		primaryKey({ columns: [table.departmentId, table.userId] }),
		index("department_members_user_idx").on(table.userId),
	],
);

export const departmentOverrides = pgTable(
	"department_overrides",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		departmentId: uuid("department_id")
			.notNull()
			.references(() => departments.id, { onDelete: "cascade" }),
		roleId: uuid("role_id").references(() => roles.id, { onDelete: "cascade" }),
		userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
		allow: text("allow").array().$type<Permission[]>().notNull(),
		deny: text("deny").array().$type<Permission[]>().notNull(),
	},
	(table) => [
		uniqueIndex("department_overrides_role_idx").on(table.departmentId, table.roleId),
		uniqueIndex("department_overrides_user_idx").on(table.departmentId, table.userId),
		check(
			"department_overrides_one_target",
			sql`num_nonnulls(${table.roleId}, ${table.userId}) = 1`,
		),
	],
);

/** One signed-in browser. Its id is the `sid` claim of every access token it gets. */
export const sessions = pgTable(
	"sessions",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		userId: uuid("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		userAgent: text("user_agent"),
		/** The app it was started in. The other one refuses it. */
		surface: text("surface").$type<Surface>().notNull().default("user"),
		/** When each kind of code was last entered here. Protected permissions need both. */
		emailCodeAt: moment("email_code_at"),
		authenticatorAt: moment("authenticator_at"),
		/** The newest access token, so that replacing it can refuse it. */
		accessTokenId: text("access_token_id").notNull(),
		accessExpiresAt: moment("access_expires_at").notNull(),
		createdAt: createdAt(),
		lastUsedAt: moment("last_used_at").notNull().defaultNow(),
		expiresAt: moment("expires_at").notNull(),
		endedAt: moment("ended_at"),
	},
	(table) => [
		index("sessions_user_idx").on(table.userId),
		index("sessions_expires_at_idx").on(table.expiresAt),
	],
);

/** Used tokens are kept until the session goes, so that a stolen one is noticed. */
export const refreshTokens = pgTable(
	"refresh_tokens",
	{
		/** SHA-256. The token itself is never stored. */
		tokenHash: text("token_hash").primaryKey(),
		sessionId: uuid("session_id")
			.notNull()
			.references(() => sessions.id, { onDelete: "cascade" }),
		usedAt: moment("used_at"),
	},
	(table) => [index("refresh_tokens_session_idx").on(table.sessionId)],
);

/**
 * Access tokens that are refused although they have not expired. A row covers one token
 * or every token of one session, and is deleted once those have expired anyway.
 */
export const revokedTokens = pgTable(
	"revoked_tokens",
	{
		/** SHA-256 of the token's or session's id; see auth/revocation.ts. */
		idHash: text("id_hash").primaryKey(),
		expiresAt: moment("expires_at").notNull(),
	},
	(table) => [index("revoked_tokens_expires_at_idx").on(table.expiresAt)],
);

export const codePurpose = pgEnum("code_purpose", ["sign_in", "confirm", "change_email"]);

/** One attempt to prove who you are. Deleted when it succeeds. */
export const codeChallenges = pgTable(
	"code_challenges",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		purpose: codePurpose("purpose").notNull(),
		/** Null when nobody has the address. The caller is not told. */
		userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
		email: text("email").notNull(),
		/** The app it was started in. A code works only there. */
		surface: text("surface").$type<Surface>().notNull().default("user"),
		/** HMAC of the emailed code. Null when the code comes from an authenticator app. */
		codeHash: text("code_hash"),
		wrongTries: integer("wrong_tries").notNull().default(0),
		createdAt: createdAt(),
		expiresAt: moment("expires_at").notNull(),
	},
	(table) => [
		index("code_challenges_email_idx").on(table.email, table.createdAt),
		index("code_challenges_created_at_idx").on(table.createdAt),
	],
);

export const authenticators = pgTable("authenticators", {
	userId: uuid("user_id")
		.primaryKey()
		.references(() => users.id, { onDelete: "cascade" }),
	encryptedSecret: text("encrypted_secret").notNull(),
	/** Null until the person has entered a first code from the app. */
	confirmedAt: moment("confirmed_at"),
	/** The 30-second step of the last accepted code, so that no code works twice. */
	lastStep: bigint("last_step", { mode: "number" }).notNull().default(0),
});

export const recoveryCodes = pgTable(
	"recovery_codes",
	{
		/** HMAC. Deleted on use. */
		codeHash: text("code_hash").primaryKey(),
		userId: uuid("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
	},
	(table) => [index("recovery_codes_user_idx").on(table.userId)],
);

export const auditResult = pgEnum("audit_result", ["allowed", "refused"]);

/** Insert only: a trigger in the migrations refuses UPDATE and DELETE. */
export const auditEvents = pgTable(
	"audit_events",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		at: moment("at").notNull().defaultNow(),
		requestId: text("request_id").notNull(),
		/** No foreign keys: the record outlives what it names. */
		actorId: uuid("actor_id"),
		sessionId: uuid("session_id"),
		address: text("address"),
		action: text("action").notNull(),
		result: auditResult("result").notNull(),
		targetType: text("target_type"),
		targetId: text("target_id"),
		departmentId: uuid("department_id"),
		detail: jsonb("detail").$type<Record<string, unknown>>().notNull(),
		/** The transaction that wrote it. The Audit sealer uses it to miss none. */
		xid: bigint("xid", { mode: "bigint" })
			.notNull()
			.default(sql`(pg_current_xact_id()::text)::bigint`),
		/** For service accounts, which are not in `users`. */
		serviceAccountId: uuid("service_account_id"),
		/** Set when a key was used, also a person's own. */
		apiKeyId: uuid("api_key_id"),
	},
	(table) => [
		index("audit_events_xid_idx").on(table.xid),
		index("audit_events_department_idx").on(table.departmentId, table.at),
		index("audit_events_at_idx").on(table.at, table.id),
		index("audit_events_actor_idx").on(table.actorId, table.at),
		index("audit_events_target_idx").on(table.targetId, table.at),
	],
);

export type User = typeof users.$inferSelect;
export type AuditEvent = typeof auditEvents.$inferSelect;

const bytes = (name: string) => bigint(name, { mode: "number" });
const departmentId = () =>
	uuid("department_id")
		.notNull()
		.references(() => departments.id);

/** A system that uses the API with keys. It belongs to a department, not to a person. */
export const serviceAccounts = pgTable(
	"service_accounts",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		departmentId: departmentId(),
		name: text("name").notNull(),
		disabledAt: moment("disabled_at"),
		createdAt: createdAt(),
	},
	(table) => [uniqueIndex("service_accounts_name_idx").on(table.departmentId, table.name)],
);

export const apiKeys = pgTable(
	"api_keys",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		/** One of the two: a system's key, or a person's own. */
		serviceAccountId: uuid("service_account_id").references(() => serviceAccounts.id, {
			onDelete: "cascade",
		}),
		userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
		/** A key works in one department only. */
		departmentId: uuid("department_id")
			.notNull()
			.references(() => departments.id, { onDelete: "cascade" }),
		name: text("name").notNull(),
		/** What allowed it. Unique, so that one approval makes one key, also at the same moment. */
		approvalId: uuid("approval_id"),
		/** The first characters, so that people can tell keys apart. */
		prefix: text("prefix").notNull(),
		/** SHA-256. The key itself is shown once. */
		keyHash: text("key_hash").notNull(),
		permissions: text("permissions").array().$type<Permission[]>().notNull(),
		/** CIDR ranges. Empty allows every address. */
		allowedRanges: text("allowed_ranges").array().notNull(),
		createdAt: createdAt(),
		expiresAt: moment("expires_at").notNull(),
		lastUsedAt: moment("last_used_at"),
		revokedAt: moment("revoked_at"),
	},
	(table) => [
		uniqueIndex("api_keys_hash_idx").on(table.keyHash),
		uniqueIndex("api_keys_approval_idx").on(table.approvalId),
		index("api_keys_account_idx").on(table.serviceAccountId),
		index("api_keys_user_idx").on(table.userId),
		check(
			"api_keys_one_holder",
			sql`num_nonnulls(${table.serviceAccountId}, ${table.userId}) = 1`,
		),
	],
);

export const fileKind = pgEnum("file_kind", ["input", "result"]);
export const fileStatus = pgEnum("file_status", ["uploading", "ready", "quarantined", "deleted"]);

export const files = pgTable(
	"files",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		departmentId: departmentId(),
		/** Exactly one of the two. No foreign key on the person: the record outlives them. */
		ownerId: uuid("owner_id"),
		serviceAccountId: uuid("service_account_id"),
		kind: fileKind("kind").notNull(),
		status: fileStatus("status").notNull(),
		name: text("name").notNull(),
		format: text("format").notNull(),
		size: bytes("size").notNull(),
		storageKey: text("storage_key").notNull(),
		/** The storage's id of an unfinished multipart upload. */
		uploadId: text("upload_id"),
		/** What found this upload clean, and when. Null: nobody may download it yet. */
		scannedWith: text("scanned_with"),
		scannedAt: moment("scanned_at"),
		createdAt: createdAt(),
		/** Null while a job still needs the file. */
		expiresAt: moment("expires_at"),
		/** Set when the storage refused to delete it, so that it holds up no other. */
		deleteAgainAt: moment("delete_again_at"),
		deletedAt: moment("deleted_at"),
	},
	(table) => [
		uniqueIndex("files_storage_key_idx").on(table.storageKey),
		index("files_department_idx").on(table.departmentId, table.createdAt, table.id),
		index("files_owner_idx")
			.on(table.ownerId, table.departmentId, table.createdAt, table.id)
			.where(sql`${table.ownerId} is not null`),
		index("files_service_idx")
			.on(table.serviceAccountId, table.departmentId, table.createdAt, table.id)
			.where(sql`${table.serviceAccountId} is not null`),
		index("files_stored_idx")
			.on(table.departmentId, table.size)
			.where(sql`${table.deletedAt} is null`),
		index("files_deleted_idx")
			.on(table.departmentId, table.deletedAt)
			.where(sql`${table.deletedAt} is not null`),
		index("files_expires_at_idx").on(table.expiresAt).where(sql`${table.deletedAt} is null`),
		check(
			"files_one_owner",
			sql`num_nonnulls(${table.ownerId}, ${table.serviceAccountId}) = 1`,
		),
	],
);

export const jobStatus = pgEnum("job_status", ["active", "completed", "failed", "cancelled"]);

/** One request. `failed` means that at least one of its tasks failed. */
export const jobs = pgTable(
	"jobs",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		departmentId: departmentId(),
		createdById: uuid("created_by_id"),
		serviceAccountId: uuid("service_account_id"),
		status: jobStatus("status").notNull().default("active"),
		taskCount: integer("task_count").notNull(),
		completedCount: integer("completed_count").notNull().default(0),
		failedCount: integer("failed_count").notNull().default(0),
		cancelledCount: integer("cancelled_count").notNull().default(0),
		/** Hours to keep the results. */
		keepHours: integer("keep_hours").notNull(),
		idempotencyKey: text("idempotency_key"),
		/** SHA-256 of the request, so that one key cannot be used for two requests. */
		requestHash: text("request_hash").notNull(),
		createdAt: createdAt(),
		finishedAt: moment("finished_at"),
		/** Who stopped it by hand, and why. Null for a system, which only stops its own. */
		stoppedById: uuid("stopped_by_id"),
		stopReason: text("stop_reason"),
	},
	(table) => [
		index("jobs_department_idx").on(table.departmentId, table.createdAt, table.id),
		index("jobs_creator_idx")
			.on(table.createdById, table.departmentId, table.createdAt, table.id)
			.where(sql`${table.createdById} is not null`),
		index("jobs_service_idx")
			.on(table.serviceAccountId, table.departmentId, table.createdAt, table.id)
			.where(sql`${table.serviceAccountId} is not null`),
		index("jobs_finished_idx")
			.on(table.departmentId, table.finishedAt)
			.where(sql`${table.finishedAt} is not null`),
		uniqueIndex("jobs_idempotency_idx").on(
			table.departmentId,
			sql`coalesce(${table.createdById}, ${table.serviceAccountId})`,
			table.idempotencyKey,
		),
		check(
			"jobs_one_creator",
			sql`num_nonnulls(${table.createdById}, ${table.serviceAccountId}) = 1`,
		),
	],
);

export const taskStatus = pgEnum("task_status", [
	"waiting",
	"queued",
	"running",
	"completed",
	"failed",
	"cancelled",
]);
export const familyName = pgEnum("converter_family", [
	"image",
	"document",
	"media",
	"ebook",
	"data",
]);

/** One input file and one target format. A waiting row is the message still to be sent. */
export const tasks = pgTable(
	"tasks",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		/** The place in the request, so that files come back in the order they were given. */
		position: integer("position").notNull().default(0),
		jobId: uuid("job_id")
			.notNull()
			.references(() => jobs.id, { onDelete: "cascade" }),
		departmentId: departmentId(),
		inputFileId: uuid("input_file_id")
			.notNull()
			.references(() => files.id),
		resultFileId: uuid("result_file_id").references(() => files.id),
		family: familyName("family").notNull(),
		queue: text("queue").notNull(),
		targetFormat: text("target_format").notNull(),
		options: jsonb("options").$type<Record<string, unknown>>().notNull(),
		status: taskStatus("status").notNull().default("waiting"),
		/** Attempts that were released to the queue. */
		attempt: integer("attempt").notNull().default(0),
		/** Attempts up to this one no longer count, because an operator started the task over. */
		forgivenAttempts: integer("forgiven_attempts").notNull().default(0),
		/** Not released before this moment. */
		availableAt: moment("available_at").notNull().defaultNow(),
		queuedAt: moment("queued_at"),
		/** SHA-256 of the token in the queue message. */
		tokenHash: text("token_hash"),
		/** SHA-256 of the newest lease. An older one is refused. */
		leaseHash: text("lease_hash"),
		leaseExpiresAt: moment("lease_expires_at"),
		progress: integer("progress").notNull().default(0),
		/** Shown to the user. */
		errorCode: text("error_code"),
		createdAt: createdAt(),
		finishedAt: moment("finished_at"),
	},
	(table) => [
		index("tasks_job_idx").on(table.jobId, table.position),
		index("tasks_waiting_idx")
			.on(table.queue, table.departmentId, table.availableAt, table.id)
			.where(sql`${table.status} = 'waiting'`),
		index("tasks_active_idx")
			.on(table.departmentId, table.status)
			.where(sql`${table.status} in ('queued', 'running')`),
		index("tasks_backlog_idx")
			.on(table.queue, table.status, table.availableAt)
			.where(sql`${table.status} in ('waiting', 'queued', 'running')`),
		index("tasks_input_idx").on(table.inputFileId),
		index("tasks_created_idx").on(table.createdAt, table.id),
		index("tasks_finished_idx").on(table.finishedAt),
		index("tasks_result_idx").on(table.resultFileId),
		index("tasks_infected_idx")
			.on(table.finishedAt)
			.where(sql`${table.errorCode} = 'infected'`),
	],
);

export const attemptOutcome = pgEnum("attempt_outcome", [
	"completed",
	"failed",
	"invalid",
	"infected",
	"lost",
	"cancelled",
]);

/** For operators: what happened on each try. */
export const taskAttempts = pgTable(
	"task_attempts",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		taskId: uuid("task_id")
			.notNull()
			.references(() => tasks.id, { onDelete: "cascade" }),
		departmentId: departmentId(),
		attempt: integer("attempt").notNull(),
		workerId: text("worker_id").notNull(),
		startedAt: moment("started_at").notNull().defaultNow(),
		finishedAt: moment("finished_at"),
		outcome: attemptOutcome("outcome"),
		errorCode: text("error_code"),
		/** The converter's own words, cut short. Never shown to callers. */
		detail: text("detail"),
		cpuMillis: integer("cpu_millis"),
	},
	(table) => [
		index("task_attempts_task_idx").on(table.taskId, table.startedAt),
		index("task_attempts_lost_idx").on(table.finishedAt).where(sql`${table.outcome} = 'lost'`),
	],
);

/**
 * What was converted in each hour, for graphs. Counted once by the Dispatcher, because
 * counting tasks for every page view would read millions of rows. Outlives the tasks.
 */
export const usageHours = pgTable(
	"usage_hours",
	{
		hour: moment("hour").notNull(),
		departmentId: uuid("department_id")
			.notNull()
			.references(() => departments.id, { onDelete: "cascade" }),
		/** A person or a service account. */
		callerId: uuid("caller_id").notNull(),
		isService: boolean("is_service").notNull(),
		sourceFormat: text("source_format").notNull(),
		targetFormat: text("target_format").notNull(),
		outcome: taskStatus("outcome").notNull(),
		/** Empty unless it failed. */
		errorCode: text("error_code").notNull(),
		tasks: integer("tasks").notNull(),
		inputBytes: bytes("input_bytes").notNull(),
		outputBytes: bytes("output_bytes").notNull(),
		cpuMillis: bytes("cpu_millis").notNull(),
		/** From the request until a worker began, over all tasks that began. */
		waitMillis: bytes("wait_millis").notNull(),
		started: integer("started").notNull(),
		/** Of those, how many began within 10 seconds. */
		startedSoon: integer("started_soon").notNull(),
	},
	(table) => [
		primaryKey({
			columns: [
				table.hour,
				table.departmentId,
				table.callerId,
				table.sourceFormat,
				table.targetFormat,
				table.outcome,
				table.errorCode,
			],
		}),
		index("usage_hours_department_idx").on(table.departmentId, table.hour),
		index("usage_hours_caller_idx").on(table.callerId, table.hour),
	],
);

/** How much each department had stored, once a day. */
export const storageDays = pgTable(
	"storage_days",
	{
		day: date("day", { mode: "string" }).notNull(),
		departmentId: uuid("department_id")
			.notNull()
			.references(() => departments.id, { onDelete: "cascade" }),
		files: integer("files").notNull(),
		bytes: bytes("bytes").notNull(),
	},
	(table) => [primaryKey({ columns: [table.day, table.departmentId] })],
);

export const converterPauses = pgTable("converter_pauses", {
	family: familyName("family").primaryKey(),
	reason: text("reason").notNull(),
	pausedById: uuid("paused_by_id").notNull(),
	pausedAt: moment("paused_at").notNull().defaultNow(),
});

/**
 * Limits and retention. The newest row of a department, or of the organisation when the
 * department is null, is the one in force. Rows are never changed, so this is the history.
 */
export const settingVersions = pgTable(
	"setting_versions",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		departmentId: uuid("department_id").references(() => departments.id, {
			onDelete: "cascade",
		}),
		values: jsonb("values").$type<Record<string, unknown>>().notNull(),
		reason: text("reason").notNull(),
		changedById: uuid("changed_by_id"),
		createdAt: createdAt(),
	},
	(table) => [index("setting_versions_scope_idx").on(table.departmentId, table.createdAt)],
);

export const endpointKind = pgEnum("endpoint_kind", ["webhook", "discord"]);

export const webhookEndpoints = pgTable(
	"webhook_endpoints",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		departmentId: departmentId(),
		kind: endpointKind("kind").notNull(),
		name: text("name").notNull(),
		/** Encrypted: a Discord address is a secret by itself. */
		encryptedUrl: text("encrypted_url").notNull(),
		/** Only the host, to show. */
		host: text("host").notNull(),
		/** Null for Discord, which does not check signatures. */
		encryptedSecret: text("encrypted_secret"),
		events: text("events").array().notNull(),
		includeFileNames: boolean("include_file_names").notNull().default(false),
		disabledAt: moment("disabled_at"),
		disabledReason: text("disabled_reason"),
		/** The first failure since the last success. */
		failingSince: moment("failing_since"),
		createdAt: createdAt(),
	},
	(table) => [index("webhook_endpoints_department_idx").on(table.departmentId)],
);

/** What happened, in the words sent to webhooks. Written with the change itself. */
export const events = pgTable(
	"events",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		departmentId: departmentId(),
		jobId: uuid("job_id").references(() => jobs.id, { onDelete: "cascade" }),
		type: text("type").notNull(),
		data: jsonb("data").$type<Record<string, unknown>>().notNull(),
		createdAt: createdAt(),
	},
	(table) => [
		index("events_job_idx").on(table.jobId, table.createdAt),
		index("events_created_at_idx").on(table.createdAt),
	],
);

export const deliveryStatus = pgEnum("delivery_status", [
	"waiting",
	"queued",
	"delivered",
	"failed",
]);

export const deliveries = pgTable(
	"deliveries",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		eventId: uuid("event_id")
			.notNull()
			.references(() => events.id, { onDelete: "cascade" }),
		endpointId: uuid("endpoint_id")
			.notNull()
			.references(() => webhookEndpoints.id, { onDelete: "cascade" }),
		departmentId: departmentId(),
		status: deliveryStatus("status").notNull().default("waiting"),
		attempts: integer("attempts").notNull().default(0),
		nextAttemptAt: moment("next_attempt_at").notNull().defaultNow(),
		queuedAt: moment("queued_at"),
		lastStatusCode: integer("last_status_code"),
		lastError: text("last_error"),
		createdAt: createdAt(),
		finishedAt: moment("finished_at"),
	},
	(table) => [
		index("deliveries_due_idx").on(table.nextAttemptAt).where(sql`${table.status} = 'waiting'`),
		index("deliveries_endpoint_idx").on(table.endpointId, table.createdAt, table.id),
		index("deliveries_event_idx").on(table.eventId),
		index("deliveries_queued_idx")
			.on(table.nextAttemptAt)
			.where(sql`${table.status} = 'queued'`),
	],
);

export const approvalStatus = pgEnum("approval_status", [
	"pending",
	"approved",
	"refused",
	"withdrawn",
	"expired",
]);

/** An action waiting for a second person. What runs is exactly `input`. */
export const approvals = pgTable(
	"approvals",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		action: text("action").notNull(),
		input: jsonb("input").$type<Record<string, unknown>>().notNull(),
		reason: text("reason").notNull(),
		status: approvalStatus("status").notNull().default("pending"),
		requestedById: uuid("requested_by_id").notNull(),
		decidedById: uuid("decided_by_id"),
		decisionReason: text("decision_reason"),
		createdAt: createdAt(),
		decidedAt: moment("decided_at"),
		expiresAt: moment("expires_at").notNull(),
		/** For actions that open something for a while, such as another person's file. */
		usableUntil: moment("usable_until"),
	},
	(table) => [
		index("approvals_status_idx").on(table.status, table.createdAt),
		check(
			"approvals_two_people",
			sql`${table.decidedById} is distinct from ${table.requestedById} or ${table.status} = 'withdrawn'`,
		),
	],
);

/**
 * Each seal covers the audit events of the transactions from `fromXid` up to, but not
 * including, `toXid`. Events are found that way because they may not be updated.
 */
export const auditSeals = pgTable("audit_seals", {
	number: bigint("number", { mode: "number" }).primaryKey(),
	fromXid: bigint("from_xid", { mode: "bigint" }).notNull(),
	toXid: bigint("to_xid", { mode: "bigint" }).notNull(),
	eventCount: integer("event_count").notNull(),
	previousHash: text("previous_hash").notNull(),
	hash: text("hash").notNull(),
	signature: text("signature").notNull(),
	keyId: text("key_id").notNull(),
	objectKey: text("object_key").notNull(),
	createdAt: createdAt(),
	/** Set when its events were kept long enough and are now in the archive only. */
	eventsDeletedAt: moment("events_deleted_at"),
});
