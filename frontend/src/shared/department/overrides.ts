import {
	DEPARTMENT_PERMISSIONS,
	type DepartmentPermission,
	EVERYONE_PERMISSIONS,
	type Permission,
} from "@paperwasp/backend/permissions";

export type Stance = "allow" | "inherit" | "deny";
export interface Rule {
	allow: readonly Permission[];
	deny: readonly Permission[];
}
export type Stances = Record<DepartmentPermission, Stance>;

export const NO_RULE: Rule = { allow: [], deny: [] };

export function toStances({ allow, deny }: Rule): Stances {
	return Object.fromEntries(
		DEPARTMENT_PERMISSIONS.map((permission) => [
			permission,
			allow.includes(permission) ? "allow" : deny.includes(permission) ? "deny" : "inherit",
		]),
	) as Stances;
}

export function toRule(stances: Stances) {
	const having = (stance: Stance) =>
		DEPARTMENT_PERMISSIONS.filter((permission) => stances[permission] === stance);

	return { allow: having("allow"), deny: having("deny") };
}

export const changedStances = (before: Stances, after: Stances): DepartmentPermission[] =>
	DEPARTMENT_PERMISSIONS.filter((permission) => before[permission] !== after[permission]);

interface Caller {
	/** What the caller holds in this department. */
	held: readonly string[];
	isAdministrator: boolean;
}

/** Why the caller cannot choose this, or undefined when they can. The server checks again. */
export function whyLocked(
	permission: DepartmentPermission,
	stance: Stance,
	{ held, isAdministrator, isEveryone }: Caller & { isEveryone: boolean },
): string | undefined {
	if (!isAdministrator && !held.includes(permission)) return "You do not have this yourself.";
	if (stance === "allow" && isEveryone && !EVERYONE_PERMISSIONS.has(permission)) {
		return "Cannot be allowed for everyone.";
	}

	return undefined;
}

interface RoleLike {
	id: string;
	permissions: readonly string[];
}
interface Roles {
	role: RoleLike | undefined;
	everyone: RoleLike | undefined;
	/** The rule for Everyone in this department, which counts before that of a role. */
	everyoneHere: Rule | undefined;
}

/** Whether a role has the permission in a department without a rule of its own there. */
export function inheritedBy(
	permission: DepartmentPermission,
	subjectId: string,
	{ role, everyone, everyoneHere = NO_RULE }: Roles,
): boolean {
	const isGiven = [role, everyone].some((one) => one?.permissions.includes(permission));
	if (subjectId === everyone?.id) return everyone.permissions.includes(permission);
	if (everyoneHere.allow.includes(permission)) return true;

	return isGiven && !everyoneHere.deny.includes(permission);
}
