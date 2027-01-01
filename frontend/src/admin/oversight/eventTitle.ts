import { permissionName } from "../../shared/permissions";
import { AUDIT_ACTIONS } from "../../shared/words";
import type { AuditEvent } from "./auditQuery";
import { joined, type Names, peopleInRequest, requestAbout, requestTitle } from "./requests";

type Told = Pick<AuditEvent, "action" | "targetType" | "targetId" | "departmentId" | "detail">;
type Detail = Record<string, unknown>;

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const ids = (value: unknown): string[] =>
	Array.isArray(value) ? value.filter((one) => typeof one === "string") : [];

export const isPerson = ({ targetType }: Pick<Told, "targetType">): boolean =>
	targetType === "user" || targetType === "person";

/** Everybody a sentence about the event may name. */
export function peopleInEvent(event: Told & Pick<AuditEvent, "actorId">) {
	const { userId, requestedById, input } = event.detail as Detail;

	return [
		event.actorId,
		isPerson(event) ? event.targetId : undefined,
		text(userId) || undefined,
		text(requestedById) || undefined,
		...peopleInRequest(input),
	];
}

/** What each sentence is made of. */
interface Parts {
	/** The person it was about. */
	who: string;
	role: string;
	department: string;
	/** The recorded name of a role, department, key or account. */
	name: string;
	detail: Detail;
	names: Names;
}

function changedRoles({ who, detail, names }: Parts): string {
	const [from, to] = [ids(detail.from), ids(detail.to)];
	const given = to.filter((id) => !from.includes(id)).map(names.role);
	const taken = from.filter((id) => !to.includes(id)).map(names.role);
	const roles = (list: string[]) => `the ${list.length === 1 ? "role" : "roles"} ${joined(list)}`;

	if (given.length > 0 && taken.length > 0)
		return `Changed the roles of ${who}: added ${joined(given)}, removed ${joined(taken)}`;
	if (given.length > 0) return `Gave ${who} ${roles(given)}`;

	return taken.length > 0 ? `Removed ${roles(taken)} from ${who}` : `Changed the roles of ${who}`;
}

const SENTENCES: Record<string, (parts: Parts) => string> = {
	"api_key.changed": ({ name }) => name && `Changed the API key ${name}`,
	"api_key.created": ({ name }) => name && `Created the API key ${name}`,
	"api_key.revoked": ({ name }) => name && `Revoked the API key ${name}`,
	"department.created": ({ name }) => name && `Created the department ${name}`,
	"department.member_added": ({ who, department }) => `Added ${who} to ${department}`,
	"department.member_removed": ({ who, department }) => `Removed ${who} from ${department}`,
	"department.override_changed": ({ who, role, department }) =>
		`Changed what ${who || `the role ${role}`} may do in ${department}`,
	"person.api_keys_allowed": ({ who }) => `Allowed ${who} to create API keys`,
	"person.api_keys_blocked": ({ who }) => `Blocked ${who} from creating API keys`,
	"person.authenticator_reset": ({ who }) => `Reset the authenticator of ${who}`,
	"person.disabled": ({ who }) => `Disabled ${who}`,
	"person.edited": ({ who }) => `Changed the name or email address of ${who}`,
	"person.enabled": ({ who }) => `Enabled ${who}`,
	"person.invited": ({ who, name }) => `Invited ${name || who}`,
	"person.made_owner": ({ who }) => `Gave ${who} the role Owner`,
	"person.role_given": ({ who, role }) => `Gave ${who} the role ${role}`,
	"person.role_taken": ({ who, role }) => `Removed the role ${role} from ${who}`,
	"person.roles_changed": changedRoles,
	"person.sessions_ended": ({ who }) => `Signed ${who} out everywhere`,
	"role.changed": ({ role }) => `Changed the role ${role}`,
	"role.created": ({ name, role }) => `Created the role ${name || role}`,
	"role.deleted": ({ name }) => name && `Deleted the role ${name}`,
	"service_account.created": ({ name }) => name && `Created the service account ${name}`,
	"settings.changed": ({ department }) =>
		department ? `Changed the limits of ${department}` : "Changed the organisation's settings",
};

/** The role is named in the details, or is the target of the event. */
function roleOf({ targetType, targetId, detail }: Told, names: Names): string {
	const { role, from } = detail as { role?: { name?: string }; from?: { name?: string } };
	if (role?.name) return role.name;

	return targetType === "role" ? (from?.name ?? names.role(targetId ?? "")) : "";
}

function aboutRequest({ action, detail }: Told, known: string, names: Names): string {
	const { action: asked, input, requestedById } = detail as Detail;
	if (input) return `${known}: ${requestTitle(text(asked), input, names)}`;

	const from = text(requestedById) && ` from ${names.person(text(requestedById))}`;
	const about = text(asked) && `, about ${requestAbout(text(asked))}`;

	// "A request expired" has no room for more in the middle.
	return action === "approval.expired" ? `${known}${about}` : `${known}${from}${about}`;
}

/** What happened and to whom, in one line. */
export function eventTitle(event: Told, names: Names): string {
	const { action, targetId, departmentId } = event;
	const detail = event.detail as Detail;
	const known = AUDIT_ACTIONS[action];

	// A refused call is recorded under the permission that was missing.
	if (!known) return `Tried without permission: ${permissionName(action)}`;
	if (action.startsWith("approval.")) return aboutRequest(event, known, names);

	const sentence = SENTENCES[action]?.({
		who: isPerson(event) && targetId ? names.person(targetId) : "",
		role: roleOf(event, names),
		department: departmentId ? names.department(departmentId) : "",
		name: text(detail.name),
		detail,
		names,
	});

	return sentence || known;
}
