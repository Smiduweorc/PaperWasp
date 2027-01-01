import { type } from "arktype";
import { PERMISSIONS } from "../auth/permissions";
import { type ErrorCode, HTTP_STATUS } from "../lib/errors";
import { named } from "./registry";

/** Response shapes, as the client receives them. The tests hold every response to them. */
const permission = type.enumerated(...PERMISSIONS);

export const AccountView = named(
	"Account",
	type({
		id: "string.uuid",
		email: "string",
		name: "string",
		hasAuthenticator: "boolean",
		signInChangesInPanel: "boolean",
		permissions: permission.array(),
		apiKeysBlocked: "boolean",
		roles: type({ id: "string.uuid", position: "number" }).array(),
		departments: type({ id: "string.uuid", permissions: permission.array() }).array(),
	}),
);

/** What GET /account answers to an API key. */
export const KeyView = named(
	"KeyAccount",
	type({
		kind: "'api_key'",
		id: "string.uuid",
		name: "string",
		department: type({ id: "string.uuid", name: "string" }),
		permissions: permission.array(),
		expiresAt: "string",
	}),
);

export const HealthView = named("Health", type({ status: "'ok'", uptime: "number" }));

/** rest/errors.ts's body. The codes are lib/errors.ts's, read off the status map. */
export const ErrorBody = named(
	"Error",
	type({
		error: {
			code: type.enumerated(...(Object.keys(HTTP_STATUS) as ErrorCode[])),
			message: "string",
			requestId: "string",
		},
	}),
);

const MOMENT = "string.date.iso";

export const WebhookEndpointView = named(
	"WebhookEndpoint",
	type({
		id: "string.uuid",
		departmentId: "string.uuid",
		kind: "'webhook' | 'discord'",
		name: "string",
		host: "string",
		events: "string[]",
		includeFileNames: "boolean",
		disabledAt: `${MOMENT} | null`,
		disabledReason: "string | null",
		failingSince: `${MOMENT} | null`,
		"lastResult?": "'delivered' | 'failed' | null",
		createdAt: MOMENT,
	}),
);
export const NewEndpointView = named(
	"NewWebhookEndpoint",
	WebhookEndpointView.and({ secret: "string | null" }),
);
export const NewSecretView = named("NewWebhookSecret", type({ secret: "string" }));
export const DeliveryView = named(
	"WebhookDelivery",
	type({
		id: "string.uuid",
		eventId: "string.uuid",
		eventType: "string",
		jobId: "string.uuid | null",
		status: "'waiting' | 'queued' | 'delivered' | 'failed'",
		attempts: "number.integer",
		nextAttemptAt: MOMENT,
		lastStatusCode: "number.integer | null",
		lastError: "string | null",
		createdAt: MOMENT,
		finishedAt: `${MOMENT} | null`,
	}),
);
export const QueuedDeliveryView = named(
	"QueuedWebhookDelivery",
	type({ deliveryId: "string.uuid" }),
);
export const DoneView = named("Done", type({ ok: "true" }));

const ORNULL = "string | null";

export const FileView = named(
	"File",
	type({
		id: "string.uuid",
		departmentId: "string.uuid",
		ownerId: "string.uuid | null",
		kind: "'input' | 'result'",
		status: "'uploading' | 'ready' | 'quarantined' | 'deleted'",
		name: "string",
		format: "string",
		size: "number",
		createdAt: "string",
		expiresAt: ORNULL,
	}),
);
export const UploadView = named(
	"Upload",
	type({
		id: "string.uuid",
		partBytes: "number",
		parts: type({ number: "number", size: "number", url: "string" }).array(),
		/** Only when resuming: complete the upload with these as well. */
		"done?": type({ number: "number", etag: "string" }).array(),
	}),
);
export const JobView = named(
	"Job",
	type({
		id: "string.uuid",
		departmentId: "string.uuid",
		createdById: "string.uuid | null",
		serviceAccountId: "string.uuid | null",
		status: "'active' | 'completed' | 'failed' | 'cancelled'",
		taskCount: "number",
		completedCount: "number",
		failedCount: "number",
		cancelledCount: "number",
		keepHours: "number",
		createdAt: "string",
		finishedAt: ORNULL,
		stoppedById: "string.uuid | null",
		stopReason: ORNULL,
	}),
);
const names = {
	startedBy: type({ id: "string.uuid", name: "string", isService: "boolean" }).or("null"),
	stoppedBy: type({ id: "string.uuid", name: "string" }).or("null"),
} as const;
export const NamedJobView = named("NamedJob", JobView.and(names));
export const ListedJobView = named(
	"ListedJob",
	JobView.and(names).and({ firstFileName: ORNULL, targetFormats: "string[]" }),
);
export const TaskView = named(
	"Task",
	type({
		id: "string.uuid",
		status: "'waiting' | 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'",
		progress: "number",
		errorCode: ORNULL,
		inputFileId: "string.uuid",
		inputName: "string",
		targetFormat: "string",
		options: "object",
		resultFileId: "string.uuid | null",
		finishedAt: ORNULL,
	}),
);
export const FormatsView = named(
	"Formats",
	type({
		conversions: type({
			family: "string",
			from: "string[]",
			to: "string[]",
			options: "string[]",
		}).array(),
		options: "object",
	}),
);
