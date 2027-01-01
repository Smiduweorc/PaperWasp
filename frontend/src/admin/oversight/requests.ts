import type { SettingKey, Settings } from "../../shared/department/settingFields";

/** What the server stores for each action. Older requests may lack a field. */
export interface RequestInput {
	name?: string;
	email?: string;
	permissions?: string[];
	roleId?: string;
	add?: string[];
	remove?: string[];
	userId?: string;
	roleIds?: string[];
	departmentId?: string | null;
	target?: { roleId?: string; userId?: string };
	allow?: string[];
	deny?: string[];
	set?: Partial<Settings>;
	reset?: SettingKey[];
	fileId?: string;
}

/** How ids are said. Each gives words that fit in a sentence, also for unknown ones. */
export interface Names {
	person: (id: string) => string;
	role: (id: string) => string;
	department: (id: string) => string;
}

export function joined(list: readonly string[]): string {
	const others = list.slice(0, -1);
	const last = list.at(-1) ?? "";

	return others.length > 0 ? `${others.join(", ")} and ${last}` : last;
}

const NAMED_MAX = 2;

/** "Omar Haddad, Lin Zhao and 4 more". */
function manyPeople(ids: readonly string[], names: Names): string {
	const more = ids.length - NAMED_MAX;
	const named = ids.slice(0, NAMED_MAX).map(names.person);

	return joined(more > 0 ? [...named, `${more} more`] : named);
}

const ADMINISTRATOR = "Administrator";

function newRoles({ userId = "", roleIds = [] }: RequestInput, names: Names): string {
	const who = names.person(userId);
	const roles = roleIds.map(names.role);

	if (roles.length === 0) return `Remove all roles from ${who}`;
	if (roles.includes(ADMINISTRATOR)) return `Make ${who} an ${ADMINISTRATOR}`;

	return `Change the roles of ${who} to ${joined(roles)}`;
}

function newMembers({ roleId = "", add = [], remove = [] }: RequestInput, names: Names): string {
	const role = names.role(roleId);
	const parts = [
		add.length > 0 && `give ${manyPeople(add, names)} the role ${role}`,
		remove.length > 0 && `remove the role ${role} from ${manyPeople(remove, names)}`,
	].filter((part) => part !== false);
	const text = parts.join(", and ");

	return text.charAt(0).toUpperCase() + text.slice(1);
}

function newDetails({ userId = "", name, email }: RequestInput, names: Names): string {
	const who = names.person(userId);
	if (email && name) return `Change the name of ${who} to ${name}, and their email address`;

	return email ? `Change the email address of ${who} to ${email}` : `Rename ${who} to ${name}`;
}

function newRules({ target, departmentId }: RequestInput, names: Names): string {
	const whose = target?.userId
		? names.person(target.userId)
		: `the role ${names.role(target?.roleId ?? "")}`;

	return `Change what ${whose} may do in ${names.department(departmentId ?? "")}`;
}

interface Kind {
	title: (input: RequestInput, names: Names) => string;
	/** For a decision, which is recorded without whom it was about. */
	about: string;
}

const KINDS: Record<string, Kind> = {
	"role.create": { title: ({ name }) => `Create the role ${name}`, about: "a new role" },
	"role.update": {
		title: ({ roleId = "", permissions, name }, names) =>
			permissions || !name
				? `Change the permissions of the role ${names.role(roleId)}`
				: `Rename the role ${names.role(roleId)} to ${name}`,
		about: "a change to a role",
	},
	"role.change_members": { title: newMembers, about: "who has a role" },
	"person.set_roles": { title: newRoles, about: "the roles of a person" },
	"person.edit": { title: newDetails, about: "a person's name or email address" },
	"person.reset_authenticator": {
		title: ({ userId = "" }, names) => `Reset the authenticator of ${names.person(userId)}`,
		about: "a person's authenticator",
	},
	"service_account.new_key": {
		title: ({ departmentId }, names) =>
			`Create a key for a service account in ${names.department(departmentId ?? "")}`,
		about: "a key for a service account",
	},
	"department.set_override": { title: newRules, about: "permissions in a department" },
	"settings.change": {
		title: ({ departmentId }, names) =>
			departmentId
				? `Change the limits of ${names.department(departmentId)}`
				: "Change the settings of the organisation",
		about: "a change to settings",
	},
	"file.open_others": {
		title: ({ departmentId }, names) =>
			`Open another person's file in ${names.department(departmentId ?? "")}`,
		about: "opening another person's file",
	},
};

/** What somebody asks for, as a command: "Make Priya Nair an Administrator". */
export const requestTitle = (action: string, input: unknown, names: Names): string =>
	KINDS[action]?.title((input ?? {}) as RequestInput, names) ?? action;

export const requestAbout = (action: string): string => KINDS[action]?.about ?? action;

export const peopleInRequest = (input: unknown): (string | undefined)[] => {
	const { userId, target, add = [], remove = [] } = (input ?? {}) as RequestInput;

	return [userId, target?.userId, ...add, ...remove];
};
