import { and, asc, desc, eq, ilike, inArray, isNull, or, type SQL } from "drizzle-orm";
import { registerAction, requestOrRun } from "../approvals/engine";
import { loadAccess } from "../auth/access";
import { authorize, changeAccess, requireActor } from "../auth/authorize";
import {
	type Access,
	can,
	canActOn,
	canEditRole,
	EVERYONE_PERMISSIONS,
	notGrantable,
	type Permission,
	PROTECTED_PERMISSIONS,
} from "../auth/permissions";
import type { Transaction } from "../auth/revocation";
import { departmentMembers, departmentOverrides, departments, roles, users } from "../db/schema";
import { AppError, isUniqueViolation, parseInput } from "../lib/errors";
import {
	CreateDepartmentInput,
	DepartmentInput,
	FindPeopleInput,
	MemberInput,
	OverrideInput,
} from "../models/people";
import { writeAudit } from "./audit.service";
import type { ServiceCtx } from "./context";

async function requireDepartment(tx: Transaction, departmentId: string): Promise<void> {
	const [found] = await tx
		.select({ id: departments.id })
		.from(departments)
		.where(eq(departments.id, departmentId));

	if (!found) throw new AppError("NOT_FOUND", "There is no such department.");
}

/** Your own departments, or all of them for people who manage them. */
export async function listDepartments(ctx: ServiceCtx) {
	const { access } = requireActor(ctx.actor);

	return ctx.db
		.select()
		.from(departments)
		.where(
			can(access, "departments.manage")
				? undefined
				: inArray(departments.id, [...access.departmentIds]),
		)
		.orderBy(asc(departments.name));
}

export async function createDepartment(ctx: ServiceCtx, input: unknown) {
	const { name } = parseInput(CreateDepartmentInput, input);

	await authorize(ctx, "departments.manage");

	try {
		return await ctx.db.transaction(async (tx) => {
			const [department] = await tx.insert(departments).values({ name }).returning();

			if (!department) throw new AppError("INTERNAL", "Insert returned no row");

			await writeAudit(tx, ctx, {
				action: "department.created",
				departmentId: department.id,
				target: { type: "department", id: department.id },
				detail: { name },
			});

			return department;
		});
	} catch (error) {
		if (isUniqueViolation(error)) {
			throw new AppError("CONFLICT", "Another department has that name.");
		}

		throw error;
	}
}

export async function listMembers(ctx: ServiceCtx, input: unknown) {
	const { departmentId } = parseInput(DepartmentInput, input);

	await authorize(ctx, "department.members", departmentId);

	return ctx.db
		.select({ id: users.id, name: users.name, email: users.email })
		.from(departmentMembers)
		.innerJoin(users, eq(users.id, departmentMembers.userId))
		.where(eq(departmentMembers.departmentId, departmentId))
		.orderBy(asc(users.name), asc(users.id));
}

/** For adding members: whoever may add them has to find them first. */
export async function findPeople(ctx: ServiceCtx, input: unknown) {
	const { departmentId, search } = parseInput(FindPeopleInput, input);

	await authorize(ctx, "department.members", departmentId);

	const pattern = `%${search.replace(/[\\%_]/g, "\\$&")}%`;

	return ctx.db
		.select({ id: users.id, name: users.name, email: users.email })
		.from(users)
		.where(
			and(
				isNull(users.disabledAt),
				or(ilike(users.name, pattern), ilike(users.email, pattern)),
			),
		)
		.orderBy(asc(users.name), asc(users.id))
		.limit(20);
}

export async function setMember(ctx: ServiceCtx, input: unknown): Promise<void> {
	const { departmentId, userId, member } = parseInput(MemberInput, input);

	await changeAccess(ctx, "department.members", departmentId, async (tx, access) => {
		// Otherwise an administrator could step into any department to read its files.
		if (member && userId === access.userId) {
			throw new AppError("FORBIDDEN", "Somebody else has to add you to a department.");
		}

		await requireDepartment(tx, departmentId);

		const [person] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId));

		if (!person) throw new AppError("NOT_FOUND", "There is no such person.");

		if (member) {
			await tx
				.insert(departmentMembers)
				.values({ departmentId, userId })
				.onConflictDoNothing();
		} else {
			await tx
				.delete(departmentMembers)
				.where(
					and(
						eq(departmentMembers.departmentId, departmentId),
						eq(departmentMembers.userId, userId),
					),
				);
		}

		await writeAudit(tx, ctx, {
			action: member ? "department.member_added" : "department.member_removed",
			departmentId,
			target: { type: "user", id: userId },
		});
	});
}

type Target = typeof OverrideInput.infer.target;

/** Returns whether the target is Everyone, after checking that the caller may change it. */
async function checkTarget(tx: Transaction, access: Access, target: Target): Promise<boolean> {
	if ("userId" in target) {
		const [person] = await tx
			.select({ id: users.id })
			.from(users)
			.where(eq(users.id, target.userId));

		if (!person) throw new AppError("NOT_FOUND", "There is no such person.");

		if (!canActOn(access, await loadAccess(tx, target.userId))) {
			throw new AppError("FORBIDDEN", "You can only change people below your highest role.");
		}

		return false;
	}

	const [role] = await tx.select().from(roles).where(eq(roles.id, target.roleId));

	if (!role) throw new AppError("NOT_FOUND", "There is no such role.");

	if (!canEditRole(access, role)) {
		throw new AppError(
			"FORBIDDEN",
			"You can only change roles below your highest one that you do not have yourself.",
		);
	}

	return role.isEveryone;
}

/** What differs. Taking a "deny" away gives a right as well, so it counts as a change. */
function changedPermissions(
	before: { allow: readonly Permission[]; deny: readonly Permission[] },
	after: { allow: readonly Permission[]; deny: readonly Permission[] },
): Permission[] {
	return [
		...new Set(before.allow).symmetricDifference(new Set(after.allow)),
		...new Set(before.deny).symmetricDifference(new Set(after.deny)),
	];
}

/** The grid of a department: every role, and what each role and person gets here. */
export async function listOverrides(ctx: ServiceCtx, input: unknown) {
	const { departmentId } = parseInput(DepartmentInput, input);

	await authorize(ctx, "department.overrides", departmentId);

	const overrides = await ctx.db
		.select({
			roleId: departmentOverrides.roleId,
			userId: departmentOverrides.userId,
			userName: users.name,
			allow: departmentOverrides.allow,
			deny: departmentOverrides.deny,
		})
		.from(departmentOverrides)
		.leftJoin(users, eq(users.id, departmentOverrides.userId))
		.where(eq(departmentOverrides.departmentId, departmentId));

	return { roles: await listAllRoles(ctx), overrides };
}

const listAllRoles = (ctx: ServiceCtx) =>
	ctx.db
		.select({
			id: roles.id,
			name: roles.name,
			position: roles.position,
			isEveryone: roles.isEveryone,
			permissions: roles.permissions,
		})
		.from(roles)
		.orderBy(desc(roles.position));

const overrideOf = (departmentId: string, target: Target) =>
	and(
		eq(departmentOverrides.departmentId, departmentId),
		"userId" in target
			? eq(departmentOverrides.userId, target.userId)
			: eq(departmentOverrides.roleId, target.roleId),
	);

async function currentOverride(tx: Transaction, where: SQL | undefined) {
	const [found] = await tx.select().from(departmentOverrides).where(where);

	return { allow: found?.allow ?? [], deny: found?.deny ?? [] };
}

const setOverrideAction = registerAction({
	name: "department.set_override",
	schema: OverrideInput.omit("reason"),
	needs: ({ departmentId }) => [{ permission: "department.overrides", departmentId }],
	async needsSecondPerson(tx, { departmentId, target, allow, deny }) {
		const before = await currentOverride(tx, overrideOf(departmentId, target));

		return changedPermissions(before, { allow, deny }).some((permission: Permission) =>
			PROTECTED_PERMISSIONS.has(permission),
		);
	},
	async execute(ctx, tx, { departmentId, target, allow, deny }): Promise<void> {
		if (allow.some((permission: Permission) => deny.includes(permission))) {
			throw new AppError("BAD_REQUEST", "A permission cannot be both allowed and denied.");
		}

		await requireDepartment(tx, departmentId);

		const isEveryone = await checkTarget(tx, ctx.access, target);

		if (
			isEveryone &&
			allow.some((permission: Permission) => !EVERYONE_PERMISSIONS.has(permission))
		) {
			throw new AppError("BAD_REQUEST", "That permission is too strong for Everyone.");
		}

		const where = overrideOf(departmentId, target);
		const before = await currentOverride(tx, where);
		const missing = notGrantable(
			ctx.access,
			changedPermissions(before, { allow, deny }),
			departmentId,
		);

		if (missing.length > 0) {
			throw new AppError(
				"FORBIDDEN",
				`You can only give or take permissions you have: ${missing.join(", ")}.`,
			);
		}

		await tx.delete(departmentOverrides).where(where);
		if (allow.length + deny.length > 0) {
			await tx.insert(departmentOverrides).values({ departmentId, ...target, allow, deny });
		}

		await writeAudit(tx, ctx, {
			action: "department.override_changed",
			departmentId,
			target:
				"userId" in target
					? { type: "user", id: target.userId }
					: { type: "role", id: target.roleId },
			detail: { from: before, to: { allow, deny }, reason: ctx.reason },
		});
	},
});

/** Replaces one role's or person's override in a department. Two empty lists remove it. */
export async function setOverride(ctx: ServiceCtx, input: unknown) {
	const { reason, ...override } = parseInput(OverrideInput, input);

	return requestOrRun(ctx, setOverrideAction, override, reason);
}
