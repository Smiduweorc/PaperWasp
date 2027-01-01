/**
 * The permission rules, without database or server imports, so the web app can use the
 * same functions to hide buttons. The services decide; see authorize() in authorize.ts.
 *
 * The model is Discord's: https://docs.discord.com/developers/topics/permissions
 */

/** Held per department, and only by its members. Department overrides can change these. */
export const DEPARTMENT_PERMISSIONS = [
	"files.convert",
	"files.view_department",
	"files.cancel_others",
	"files.delete_others",
	"files.open_others",
	"department.members",
	"department.webhooks",
	"department.service_accounts",
	"department.retention",
	"department.overrides",
	"audit.view_department",
] as const;

/** Held for the whole installation. */
export const ORGANISATION_PERMISSIONS = [
	"operation.view_queues",
	"operation.retry_tasks",
	"operation.pause_converters",
	"operation.view_errors",
	"account.api_keys",
	"api_keys.manage",
	"usage.view",
	"people.view",
	"people.invite",
	"people.edit",
	"people.disable",
	"departments.manage",
	"quotas.manage",
	"settings.manage",
	"roles.manage",
	"audit.view_all",
	"audit.export",
	"approvals.decide",
	"administrator",
] as const;

export type DepartmentPermission = (typeof DEPARTMENT_PERMISSIONS)[number];
export type OrganisationPermission = (typeof ORGANISATION_PERMISSIONS)[number];
export type Permission = DepartmentPermission | OrganisationPermission;

export const PERMISSIONS: readonly Permission[] = [
	...DEPARTMENT_PERMISSIONS,
	...ORGANISATION_PERMISSIONS,
];

/** Using one of these needs both kinds of code, entered in the last few minutes. */
export const PROTECTED_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
	"files.open_others",
	"people.edit",
	"settings.manage",
	"roles.manage",
	"audit.view_all",
	"audit.export",
	"approvals.decide",
	"administrator",
]);

/** The most the Everyone role can hold, so one wrong switch cannot open the installation. */
export const EVERYONE_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
	"files.convert",
	"files.view_department",
]);

/** Administrator does not include it: reading other people's files is given on its own. */
const NOT_IN_ADMINISTRATOR: Permission = "files.open_others";

export interface Role {
	id: string;
	position: number;
	permissions: readonly Permission[];
}

/** One department's change to one role or one person. Everyone is a role like any other. */
export interface Override {
	departmentId: string;
	roleId: string | null;
	userId: string | null;
	allow: readonly Permission[];
	deny: readonly Permission[];
}

/** Everything needed to work out what one person may do. */
export interface Access {
	userId: string;
	everyone: Role;
	/** Without Everyone. */
	roles: readonly Role[];
	departmentIds: readonly string[];
	/** Only the overrides that concern this person. */
	overrides: readonly Override[];
}

const isDepartmentPermission = (permission: Permission): permission is DepartmentPermission =>
	(DEPARTMENT_PERMISSIONS as readonly Permission[]).includes(permission);

function fromRoles(access: Access): Set<Permission> {
	return new Set([access.everyone, ...access.roles].flatMap((role) => role.permissions));
}

export function isAdministrator(access: Access): boolean {
	return fromRoles(access).has("administrator");
}

function applyOverrides(held: Set<Permission>, overrides: readonly Override[]): void {
	for (const { deny } of overrides) for (const permission of deny) held.delete(permission);
	for (const { allow } of overrides) for (const permission of allow) held.add(permission);
}

function inDepartment(access: Access, departmentId: string): Set<Permission> {
	if (!access.departmentIds.includes(departmentId)) return new Set();

	const held = fromRoles(access);
	const here = access.overrides.filter((override) => override.departmentId === departmentId);
	const roleIds = new Set(access.roles.map((role) => role.id));

	applyOverrides(
		held,
		here.filter(({ roleId }) => roleId === access.everyone.id),
	);
	applyOverrides(
		held,
		here.filter(({ roleId }) => roleId !== null && roleIds.has(roleId)),
	);
	applyOverrides(
		held,
		here.filter(({ userId }) => userId === access.userId),
	);

	return held;
}

/** May this person do this? A department permission always needs the department. */
export function can(access: Access, permission: Permission, departmentId?: string): boolean {
	if (isAdministrator(access) && permission !== NOT_IN_ADMINISTRATOR) return true;
	if (!isDepartmentPermission(permission)) return fromRoles(access).has(permission);
	if (departmentId === undefined) return false;

	return inDepartment(access, departmentId).has(permission);
}

/** The position of the person's highest role. Everyone is below every other role. */
export function rank(access: Pick<Access, "roles">): number {
	return Math.max(-1, ...access.roles.map((role) => role.position));
}

/** Nobody changes their own roles or status, or those of somebody at or above their rank. */
export function canActOn(actor: Access, target: Pick<Access, "userId" | "roles">): boolean {
	return actor.userId !== target.userId && rank(actor) > rank(target);
}

/** A role you hold is out of reach even when it is below your highest one. */
export function canEditRole(actor: Access, role: Pick<Role, "id" | "position">): boolean {
	return rank(actor) > role.position && !actor.roles.some(({ id }) => id === role.id);
}

/**
 * The permissions this person may not hand out, because they do not hold them. An
 * administrator may hand out opening others' files, but only to roles they do not hold
 * themselves, which canEditRole enforces.
 */
export function notGrantable(
	actor: Access,
	permissions: readonly Permission[],
	departmentId?: string,
): Permission[] {
	if (isAdministrator(actor)) return [];

	const held = departmentId === undefined ? fromRoles(actor) : inDepartment(actor, departmentId);

	return permissions.filter((permission) => !held.has(permission));
}

/** Through a role, or through an exception in one of their departments. */
export const holdsProtected = (access: Access): boolean =>
	[...PROTECTED_PERMISSIONS].some(
		(permission) =>
			can(access, permission) ||
			access.departmentIds.some((id) => can(access, permission, id)),
	);
