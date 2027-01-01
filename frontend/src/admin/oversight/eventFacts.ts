import {
	describeChange,
	FIELDS,
	type SettingKey,
	type Settings,
} from "../../shared/department/settingFields";
import { permissionName } from "../../shared/permissions";
import type { AuditEvent } from "./auditQuery";
import type { Names } from "./requests";

type Detail = Record<string, unknown>;

export interface EventFact {
	name: string;
	/** Several are shown as a list. */
	values: string[];
}

const LABELS: Record<string, string> = {
	allowedRanges: "Networks",
	days: "Days until it ends",
	email: "Email address",
	ended: "Sessions ended",
	error: "Error before",
	format: "Format",
	keysRevoked: "API keys revoked",
	method: "Method",
	name: "Name",
	ownFile: "Their own file",
	permissions: "Permissions",
	reason: "Reason",
	requestedById: "Asked by",
	role: "Role",
	sessionsEnded: "Sessions ended",
	size: "Size in bytes",
	tasks: "Files",
	tasksStopped: "Files stopped",
	userId: "Person",
	why: "Why",
};
const METHODS: Record<string, string> = {
	authenticator: "Authenticator app",
	email: "Email code",
	recovery_code: "Recovery code",
};
const LIST_CHANGES: Record<string, [added: string, removed: string]> = {
	allow: ["Allowed now", "No longer allowed here"],
	deny: ["Denied now", "No longer denied here"],
	permissions: ["Permissions added", "Permissions removed"],
	roles: ["Roles added", "Roles removed"],
	allowedRanges: ["Networks added", "Networks removed"],
};

/** One recorded value in words, or undefined when only the raw data can show it. */
function say(key: string, value: unknown, names: Names): string | undefined {
	if (value === null || value === undefined || value === "") return undefined;
	if (typeof value === "boolean") return value ? "Yes" : "No";
	if (typeof value === "object") return say("name", (value as Detail).name, names);

	const text = String(value);
	if (key === "userId" || key === "requestedById") return names.person(text);
	if (key === "permissions" || key === "allow" || key === "deny") return permissionName(text);
	if (key === "roles") return names.role(text);

	return key === "method" ? (METHODS[text] ?? text) : text;
}

const sayAll = (key: string, value: unknown, names: Names): string[] =>
	(Array.isArray(value) ? value : [value])
		.map((one) => say(key, one, names))
		.filter((one) => one !== undefined);

/** The difference between two recorded states of the same field. */
function changeOf(key: string, before: unknown, after: unknown, names: Names): EventFact[] {
	if (JSON.stringify(before) === JSON.stringify(after)) return [];
	if (key in FIELDS) {
		const field = key as SettingKey;
		const [was, is] = [before, after] as [Settings[SettingKey], Settings[SettingKey]];

		return [{ name: FIELDS[field].name, values: [describeChange(field, was, is)] }];
	}

	const list = LIST_CHANGES[key];
	if (list) {
		const [was, is] = [before ?? [], after ?? []] as [string[], string[]];
		const added = is.filter((one) => !was.includes(one));
		const removed = was.filter((one) => !is.includes(one));

		return [
			{ name: list[0], values: sayAll(key, added, names) },
			{ name: list[1], values: sayAll(key, removed, names) },
		];
	}

	const [was = "nothing", is = "nothing"] = [say(key, before, names), say(key, after, names)];

	return LABELS[key] ? [{ name: LABELS[key], values: [`${was} to ${is}`] }] : [];
}

function changes({ action, detail }: Pick<AuditEvent, "action" | "detail">, names: Names) {
	const { from, to } = detail as Detail;
	if (from === undefined && to === undefined) return [];
	if (action === "person.roles_changed") return changeOf("roles", from, to, names);
	if (action === "role.order_changed")
		return [{ name: "New order, highest first", values: sayAll("roles", to, names) }];
	if (action === "account.email_changed") return changeOf("email", from, to, names);
	if (action === "account.name_changed") return changeOf("name", from, to, names);
	// The time that was looked at, not a change.
	if (action.startsWith("audit.")) return [];

	const [was, is] = [from ?? {}, to ?? {}] as [Detail, Detail];

	return [...new Set([...Object.keys(was), ...Object.keys(is)])].flatMap((key) =>
		changeOf(key, was[key], is[key], names),
	);
}

/** Codes and ids that mean nothing to a reader stay in the raw data. */
export function eventFacts(
	event: Pick<AuditEvent, "action" | "detail">,
	names: Names,
): EventFact[] {
	const others = Object.entries(event.detail as Detail)
		.filter(([key]) => LABELS[key])
		.map(([key, value]) => ({ name: LABELS[key] ?? "", values: sayAll(key, value, names) }));

	return [...changes(event, names), ...others].filter(({ values }) => values.length > 0);
}
