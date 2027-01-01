import { and, eq, inArray, isNull, or } from "drizzle-orm";
import type { Surface } from "../config/surface";
import {
	departmentMembers,
	departmentOverrides,
	roles,
	sessions,
	userRoles,
	users,
} from "../db/schema";
import type { Actor } from "../services/context";
import type { TokenIdentity } from "./jwt";
import type { Access } from "./permissions";
import type { Transaction } from "./revocation";

/** Reads what a person may do, as it is now. */
export async function loadAccess(tx: Transaction, userId: string): Promise<Access> {
	const held = await tx
		.select({
			id: roles.id,
			position: roles.position,
			permissions: roles.permissions,
			isEveryone: roles.isEveryone,
		})
		.from(roles)
		.leftJoin(userRoles, and(eq(userRoles.roleId, roles.id), eq(userRoles.userId, userId)))
		.where(or(roles.isEveryone, eq(userRoles.userId, userId)));

	const everyone = held.find((role) => role.isEveryone);

	if (!everyone) throw new Error("The Everyone role is missing. Did the migrations run?");

	const memberships = await tx
		.select({ departmentId: departmentMembers.departmentId })
		.from(departmentMembers)
		.where(eq(departmentMembers.userId, userId));
	const departmentIds = memberships.map((row) => row.departmentId);

	const overrides =
		departmentIds.length === 0
			? []
			: await tx
					.select()
					.from(departmentOverrides)
					.where(
						and(
							inArray(departmentOverrides.departmentId, departmentIds),
							or(
								eq(departmentOverrides.userId, userId),
								inArray(
									departmentOverrides.roleId,
									held.map((role) => role.id),
								),
							),
						),
					);

	return {
		userId,
		everyone,
		roles: held.filter((role) => !role.isEveryone),
		departmentIds,
		overrides,
	};
}

/** Null when the session has ended or the person was disabled. */
export async function loadActor(
	tx: Transaction,
	{ userId, sessionId }: TokenIdentity,
	surface: Surface,
): Promise<Actor | null> {
	const [row] = await tx
		.select({
			email: users.email,
			emailCodeAt: sessions.emailCodeAt,
			authenticatorAt: sessions.authenticatorAt,
		})
		.from(sessions)
		.innerJoin(users, eq(users.id, sessions.userId))
		.where(
			and(
				eq(sessions.id, sessionId),
				eq(sessions.userId, userId),
				eq(sessions.surface, surface),
				isNull(sessions.endedAt),
				isNull(users.disabledAt),
			),
		);

	if (!row) return null;

	return { id: userId, sessionId, ...row, access: await loadAccess(tx, userId) };
}
