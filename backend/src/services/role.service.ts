import { count, desc, eq, getTableColumns, inArray, lt, min, sql } from "drizzle-orm";
import { registerAction, requestOrRun } from "../approvals/engine";
import { authorize, changeAccess } from "../auth/authorize";
import {
	type Access,
	canEditRole,
	EVERYONE_PERMISSIONS,
	notGrantable,
	type Permission,
	PROTECTED_PERMISSIONS,
	rank,
} from "../auth/permissions";
import type { Transaction } from "../auth/revocation";
import { roles, userRoles } from "../db/schema";
import { AppError, isUniqueViolation, parseInput } from "../lib/errors";
import { CreateRoleInput, ReorderRolesInput, RoleInput, UpdateRoleInput } from "../models/people";
import { writeAudit } from "./audit.service";
import type { ServiceCtx } from "./context";
import { requireAnAdministrator } from "./people.service";

type RoleRow = typeof roles.$inferSelect;

/** New roles go below all others, starting here. The built-in ones are above it. */
const FIRST_POSITION = 500_000;
/** Out of the way of every real position while roles swap places. */
const PARKED = 1_000_000_000;

function nameTaken(error: unknown): never {
	if (isUniqueViolation(error)) throw new AppError("CONFLICT", "Another role has that name.");

	throw error;
}

function requireGrantable(access: Access, permissions: readonly Permission[]): void {
	const missing = notGrantable(access, permissions);

	if (missing.length > 0) {
		throw new AppError(
			"FORBIDDEN",
			`You can only give or take permissions you have: ${missing.join(", ")}.`,
		);
	}
}

async function editable(tx: Transaction, access: Access, roleId: string): Promise<RoleRow> {
	const [role] = await tx.select().from(roles).where(eq(roles.id, roleId));

	if (!role) throw new AppError("NOT_FOUND", "There is no such role.");

	if (!canEditRole(access, role)) {
		throw new AppError(
			"FORBIDDEN",
			"You can only change roles below your highest one that you do not have yourself.",
		);
	}

	return role;
}

/** Highest first, Everyone last. */
export async function listRoles(ctx: ServiceCtx) {
	await authorize(ctx, "people.view");

	return ctx.db
		.select({ ...getTableColumns(roles), memberCount: count(userRoles.userId) })
		.from(roles)
		.leftJoin(userRoles, eq(userRoles.roleId, roles.id))
		.groupBy(roles.id)
		.orderBy(desc(roles.position));
}

const isProtected = (permission: Permission) => PROTECTED_PERMISSIONS.has(permission);

const createRoleAction = registerAction({
	name: "role.create",
	schema: CreateRoleInput,
	needs: () => [{ permission: "roles.manage" }],
	needsSecondPerson: async (_tx, { permissions }) => permissions.some(isProtected),
	async execute(ctx, tx, { name, permissions }): Promise<RoleRow> {
		requireGrantable(ctx.access, permissions);

		const [lowest] = await tx
			.select({ position: min(roles.position) })
			.from(roles)
			.where(eq(roles.isEveryone, false));
		const position = Math.min(FIRST_POSITION, (lowest?.position ?? FIRST_POSITION) - 1);

		if (position < 0) throw new AppError("BAD_REQUEST", "There is no room for more roles.");

		const [role] = await tx
			.insert(roles)
			.values({ name, position, permissions: [...new Set(permissions)] })
			.returning()
			.catch(nameTaken);

		if (!role) throw new AppError("INTERNAL", "Insert returned no row");

		await writeAudit(tx, ctx, {
			action: "role.created",
			target: { type: "role", id: role.id },
			detail: { name, permissions: role.permissions, reason: ctx.reason },
		});

		return role;
	},
});

/** A role with a protected permission may first need a second person. */
export async function createRole(ctx: ServiceCtx, input: unknown) {
	const { reason, ...role } = parseInput(CreateRoleInput, input);

	return requestOrRun(ctx, createRoleAction, role, reason);
}

const updateRoleAction = registerAction({
	name: "role.update",
	schema: UpdateRoleInput,
	needs: () => [{ permission: "roles.manage" }],
	async needsSecondPerson(tx, { roleId, permissions }) {
		if (!permissions) return false;

		const [role] = await tx.select().from(roles).where(eq(roles.id, roleId));

		const changed = new Set(permissions).symmetricDifference(new Set(role?.permissions));

		return [...changed].some(isProtected);
	},
	async execute(ctx, tx, { roleId, name, permissions }): Promise<RoleRow> {
		const before = await editable(tx, ctx.access, roleId);
		const wanted = new Set(permissions ?? before.permissions);

		requireGrantable(ctx.access, [...wanted.symmetricDifference(new Set(before.permissions))]);

		if (before.isEveryone && !wanted.isSubsetOf(EVERYONE_PERMISSIONS)) {
			throw new AppError("BAD_REQUEST", "That permission is too strong for Everyone.");
		}

		const [after] = await tx
			.update(roles)
			.set({ name: name ?? before.name, permissions: [...wanted] })
			.where(eq(roles.id, roleId))
			.returning()
			.catch(nameTaken);

		if (!after) throw new AppError("INTERNAL", "Update returned no row");

		await requireAnAdministrator(tx);
		await writeAudit(tx, ctx, {
			action: "role.changed",
			target: { type: "role", id: roleId },
			detail: {
				from: { name: before.name, permissions: before.permissions },
				to: { name: after.name, permissions: after.permissions },
				reason: ctx.reason,
			},
		});

		return after;
	},
});

/** Adding a protected permission may first need a second person. */
export async function updateRole(ctx: ServiceCtx, input: unknown) {
	const { reason, ...change } = parseInput(UpdateRoleInput, input);

	return requestOrRun(ctx, updateRoleAction, change, reason);
}

export async function deleteRole(ctx: ServiceCtx, input: unknown): Promise<void> {
	const { roleId } = parseInput(RoleInput, input);

	await changeAccess(ctx, "roles.manage", undefined, async (tx, access) => {
		const role = await editable(tx, access, roleId);

		if (role.isEveryone) throw new AppError("BAD_REQUEST", "Everyone cannot be deleted.");

		if (role.permissions.some(isProtected)) {
			throw new AppError(
				"CONFLICT",
				"Take its protected permissions away first. That may need a second person.",
			);
		}

		requireGrantable(access, role.permissions);
		await tx.delete(roles).where(eq(roles.id, roleId));
		await requireAnAdministrator(tx);
		await writeAudit(tx, ctx, {
			action: "role.deleted",
			target: { type: "role", id: roleId },
			detail: { name: role.name, permissions: role.permissions },
		});
	});
}

/** The roles below the caller swap positions among themselves, so none can rise past it. */
export async function reorderRoles(ctx: ServiceCtx, input: unknown): Promise<void> {
	const { roleIds } = parseInput(ReorderRolesInput, input);

	await changeAccess(ctx, "roles.manage", undefined, async (tx, access) => {
		const below = await tx
			.select({ id: roles.id, position: roles.position, isEveryone: roles.isEveryone })
			.from(roles)
			.where(lt(roles.position, rank(access)))
			.orderBy(desc(roles.position));
		const movable = below.filter((role) => !role.isEveryone);
		const wanted = new Set(roleIds);

		if (
			roleIds.length !== movable.length ||
			wanted.size !== movable.length ||
			movable.some((role) => !wanted.has(role.id))
		) {
			throw new AppError("BAD_REQUEST", "The roles have changed. Load them again.");
		}

		if (movable.length === 0) return;

		await tx
			.update(roles)
			.set({ position: sql`${roles.position} + ${PARKED}` })
			.where(inArray(roles.id, roleIds));
		for (const [index, role] of movable.entries()) {
			await tx
				.update(roles)
				.set({ position: role.position })
				.where(eq(roles.id, roleIds[index] ?? ""));
		}

		await writeAudit(tx, ctx, {
			action: "role.order_changed",
			detail: { from: movable.map((role) => role.id), to: roleIds },
		});
	});
}
