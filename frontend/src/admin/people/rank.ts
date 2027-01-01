import { canActOn, type Role, rank } from "@paperwasp/backend/permissions";
import type { inferOutput } from "@trpc/tanstack-react-query";
import type { trpc } from "../../shared/api/client";
import { may } from "../../shared/session/departments";
import type { Me } from "../../shared/session/session";

export type RoleRow = inferOutput<typeof trpc.roles.list>[number];
export type Person = inferOutput<typeof trpc.people.byId>;

const withPermissions = (roles: readonly { id: string; position: number }[]): Role[] =>
	roles.map((role) => ({ ...role, permissions: [] }));

/** The same rule as on the server: only people below your own highest role, never yourself. */
export function outranks(me: Me, person: Pick<Person, "id" | "roles">, roles: readonly RoleRow[]) {
	const positions = person.roles.map(({ id }) => ({
		id,
		position: roles.find((role) => role.id === id)?.position ?? Number.MAX_SAFE_INTEGER,
	}));

	return canActOn({ userId: me.id, roles: withPermissions(me.roles) } as never, {
		userId: person.id,
		roles: withPermissions(positions),
	});
}

export const myRank = (me: Me): number => rank({ roles: withPermissions(me.roles) });

/** Why a role cannot be given or taken by this person, or undefined when it can. */
export function whyNotGrantable(me: Me, role: RoleRow): string | undefined {
	if (role.position >= myRank(me)) return "You can only give roles below your own.";
	if (may(me, "administrator")) return undefined;

	const held = new Set<string>(me.permissions);
	const isMore = role.permissions.some(
		(permission) =>
			!held.has(permission) &&
			!me.departments.some(({ permissions }) =>
				(permissions as readonly string[]).includes(permission),
			),
	);

	return isMore ? "It has permissions that you do not have yourself." : undefined;
}
