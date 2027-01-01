import { and, asc, eq, ilike, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import {
	type PendingApproval,
	type RunCtx,
	registerAction,
	requestOrRun,
} from "../approvals/engine";
import { loadAccess } from "../auth/access";
import { authorize, changeAccess, refuse, requireActor } from "../auth/authorize";
import { removeAuthenticator } from "../auth/codes";
import {
	type Access,
	can,
	canActOn,
	holdsProtected,
	notGrantable,
	type Permission,
	PROTECTED_PERMISSIONS,
	rank,
} from "../auth/permissions";
import type { Transaction } from "../auth/revocation";
import { endSessions } from "../auth/sessions";
import { env } from "../config/env";
import { departmentMembers, departments, roles, type User, userRoles, users } from "../db/schema";
import { AppError, isUniqueViolation, parseInput } from "../lib/errors";
import {
	ChangeMembersInput,
	EditPersonInput,
	InviteInput,
	ListPeopleInput,
	NamesInput,
	PersonInput,
	PersonReasonInput,
	RoleMembersInput,
	SetRolesInput,
} from "../models/people";
import { writeAudit } from "./audit.service";
import { type ServiceCtx, sendMail } from "./context";

const emailTaken = () => new AppError("CONFLICT", "Another account uses that address.");

/** Loads the person, and refuses when they rank as high as the caller or are the caller. */
async function reachable(tx: Transaction, actor: Access, userId: string): Promise<User> {
	const [user] = await tx.select().from(users).where(eq(users.id, userId)).for("update");

	if (!user) throw new AppError("NOT_FOUND", "There is no such person.");

	if (!canActOn(actor, await loadAccess(tx, userId))) {
		throw new AppError("FORBIDDEN", "You can only change people below your highest role.");
	}

	return user;
}

/** Without this, the panel could lock everybody out. Runs under the access lock. */
export async function requireAnAdministrator(tx: Transaction): Promise<void> {
	const [admin] = await tx
		.select({ id: users.id })
		.from(users)
		.innerJoin(userRoles, eq(userRoles.userId, users.id))
		.innerJoin(roles, eq(roles.id, userRoles.roleId))
		.where(and(isNull(users.disabledAt), sql`'administrator' = any(${roles.permissions})`))
		.limit(1);

	if (!admin) throw new AppError("BAD_REQUEST", "At least one administrator must remain.");
}

function matching(search: string | undefined): SQL | undefined {
	if (!search) return undefined;

	const pattern = `%${search.replace(/[\\%_]/g, "\\$&")}%`;

	return or(ilike(users.name, pattern), ilike(users.email, pattern));
}

/** Compared in SQL, because a JavaScript Date drops the microseconds. */
const after = (cursor: string | undefined): SQL | undefined =>
	cursor === undefined
		? undefined
		: sql`(${users.createdAt}, ${users.id}) > (select c.created_at, c.id from users c where c.id = ${cursor})`;

const SEE_NAMES: readonly Permission[] = [
	"people.view",
	"audit.view_all",
	"approvals.decide",
	"operation.view_queues",
];

export async function listPeople(ctx: ServiceCtx, input: unknown) {
	const { search, limit = 50, cursor } = parseInput(ListPeopleInput, input);

	await authorize(ctx, "people.view");

	const rows = await ctx.db
		.select()
		.from(users)
		.where(and(matching(search), after(cursor)))
		.orderBy(asc(users.createdAt), asc(users.id))
		.limit(limit);

	return withRoles(ctx, rows);
}

async function withRoles(ctx: ServiceCtx, rows: readonly User[]) {
	if (rows.length === 0) return [];

	const held = await ctx.db
		.select({ userId: userRoles.userId, id: roles.id, name: roles.name })
		.from(userRoles)
		.innerJoin(roles, eq(roles.id, userRoles.roleId))
		.where(
			inArray(
				userRoles.userId,
				rows.map((row) => row.id),
			),
		);

	return rows.map((row) => ({
		...row,
		roles: held.filter(({ userId }) => userId === row.id).map(({ id, name }) => ({ id, name })),
	}));
}

export async function getPerson(ctx: ServiceCtx, input: unknown) {
	const { userId } = parseInput(PersonInput, input);

	await authorize(ctx, "people.view");

	const [person] = await withRoles(
		ctx,
		await ctx.db.select().from(users).where(eq(users.id, userId)),
	);

	if (!person) throw new AppError("NOT_FOUND", "There is no such person.");

	const memberships = await ctx.db
		.select({ id: departments.id, name: departments.name })
		.from(departmentMembers)
		.innerJoin(departments, eq(departments.id, departmentMembers.departmentId))
		.where(eq(departmentMembers.userId, userId))
		.orderBy(asc(departments.name));

	return { ...person, departments: memberships };
}

/** Puts names to the ids in lists that hold no names, such as the audit trail. */
export async function namesOf(ctx: ServiceCtx, input: unknown) {
	const { ids } = parseInput(NamesInput, input);
	const access = requireActor(ctx.actor).access;

	if (!SEE_NAMES.some((permission) => can(access, permission))) {
		return refuse(ctx, "people.view", "You may not look up people.");
	}

	return ctx.db
		.select({ id: users.id, name: users.name, email: users.email })
		.from(users)
		.where(inArray(users.id, ids));
}

/** Invited people hold only Everyone until somebody gives them a role or a department. */
export async function invite(ctx: ServiceCtx, input: unknown): Promise<User> {
	const { email, name } = parseInput(InviteInput, input);

	const actor = await authorize(ctx, "people.invite");
	const [inviter] = await ctx.db.select().from(users).where(eq(users.id, actor.id));

	try {
		const user = await ctx.db.transaction(async (tx) => {
			const [created] = await tx
				.insert(users)
				.values({ email: email.toLowerCase(), name })
				.returning();

			if (!created) throw new AppError("INTERNAL", "Insert returned no row");

			await writeAudit(tx, ctx, {
				action: "person.invited",
				target: { type: "user", id: created.id },
				detail: { email: created.email, name },
			});

			return created;
		});

		sendMail(ctx, {
			to: user.email,
			subject: "You can now use PaperWasp",
			text: `You have an account in PaperWasp, which converts files, such as Word to PDF or HEIC photos to JPEG. It was created by "${inviter?.name}" (${inviter?.email}).\n\nOpen ${env.APP_URL} and sign in with this email address, ${user.email}. You get a code by email each time and do not need a password.`,
		});

		return user;
	} catch (error) {
		if (isUniqueViolation(error)) throw emailTaken();

		throw error;
	}
}

const isProtected = (permissions: readonly Permission[]): boolean =>
	permissions.some((permission) => PROTECTED_PERMISSIONS.has(permission));

const editPersonAction = registerAction({
	name: "person.edit",
	schema: EditPersonInput.omit("reason"),
	needs: () => [{ permission: "people.edit" }],
	/** Whoever reads the mail of an account can sign in as that person, see their files and approve. */
	async needsSecondPerson(tx, { userId, email }) {
		if (!email) return false;

		const [user] = await tx.select().from(users).where(eq(users.id, userId));

		return user !== undefined && user.email !== email.toLowerCase();
	},
	async execute(ctx, tx, { userId, name, email }): Promise<{ before: User; after: User }> {
		const before = await reachable(tx, ctx.access, userId);
		const change = {
			name: name ?? before.name,
			email: email?.toLowerCase() ?? before.email,
			updatedAt: new Date(),
		};
		const [after] = await tx
			.update(users)
			.set(change)
			.where(eq(users.id, userId))
			.returning()
			.catch((error: unknown) => {
				throw isUniqueViolation(error) ? emailTaken() : error;
			});

		if (!after) throw new AppError("INTERNAL", "Update returned no row");

		// The address is how the person signs in; the name is not.
		const ended = before.email === after.email ? 0 : await endSessions(tx, userId);

		await writeAudit(tx, ctx, {
			action: "person.edited",
			target: { type: "user", id: userId },
			detail: {
				from: { name: before.name, email: before.email },
				to: { name: after.name, email: after.email },
				reason: ctx.reason,
				sessionsEnded: ended,
			},
		});

		return { before, after };
	},
	mail: ({ before, after }) =>
		before.email === after.email
			? undefined
			: {
					to: before.email,
					subject: "Your PaperWasp address was changed",
					text: "An administrator changed the email address of your account. If you did not expect this, ask an administrator.",
				},
});

export async function editPerson(ctx: ServiceCtx, input: unknown): Promise<User | PendingApproval> {
	const { reason, ...change } = parseInput(EditPersonInput, input);
	const result = await requestOrRun(ctx, editPersonAction, change, reason);

	return "after" in result ? result.after : result;
}

function requireGiveable(access: Access, role: typeof roles.$inferSelect): void {
	if (rank(access) <= role.position || notGrantable(access, role.permissions).length > 0) {
		throw new AppError("FORBIDDEN", `You cannot give or take the role "${role.name}".`);
	}
}

const setRolesAction = registerAction({
	name: "person.set_roles",
	schema: SetRolesInput,
	needs: () => [{ permission: "roles.manage" }],
	/** Also for taking one: an administrator could demote the others and then act alone. */
	async needsSecondPerson(tx, { userId, roleIds }) {
		const held = (await loadAccess(tx, userId)).roles.map((role) => role.id);
		const changed = [...new Set(roleIds).symmetricDifference(new Set(held))];
		const rows = await tx
			.select({ permissions: roles.permissions })
			.from(roles)
			.where(inArray(roles.id, changed));

		return rows.some((role) => isProtected(role.permissions));
	},
	async execute(ctx, tx, { userId, roleIds }): Promise<void> {
		await reachable(tx, ctx.access, userId);

		const wanted = new Set(roleIds);
		const target = await loadAccess(tx, userId);
		const current = new Set(target.roles.map((role) => role.id));
		const changed = [...wanted.symmetricDifference(current)];

		if (changed.length === 0) return;

		const rows = await tx.select().from(roles).where(inArray(roles.id, changed));

		if (rows.length !== changed.length || rows.some((role) => role.isEveryone)) {
			throw new AppError("BAD_REQUEST", "One of these roles does not exist.");
		}

		for (const role of rows) requireGiveable(ctx.access, role);

		await tx.delete(userRoles).where(eq(userRoles.userId, userId));
		if (wanted.size > 0) {
			await tx.insert(userRoles).values([...wanted].map((roleId) => ({ userId, roleId })));
		}
		await requireAnAdministrator(tx);

		await writeAudit(tx, ctx, {
			action: "person.roles_changed",
			target: { type: "user", id: userId },
			detail: {
				from: [...current],
				to: [...wanted],
				reason: ctx.reason,
				sessionsEnded: await endSessions(tx, userId),
			},
		});
	},
});

/**
 * Replaces the person's roles. Each one given or taken must rank below the caller. Giving
 * a protected permission may first need a second person.
 */
export async function setPersonRoles(ctx: ServiceCtx, input: unknown) {
	const { reason, ...change } = parseInput(SetRolesInput, input);

	return requestOrRun(ctx, setRolesAction, change, reason);
}

/** Who has a role, oldest account first. */
export async function listRoleMembers(ctx: ServiceCtx, input: unknown) {
	const { roleId, search, limit = 50, cursor } = parseInput(RoleMembersInput, input);

	await authorize(ctx, "people.view");

	return ctx.db
		.select({
			id: users.id,
			name: users.name,
			email: users.email,
			disabledAt: users.disabledAt,
		})
		.from(userRoles)
		.innerJoin(users, eq(users.id, userRoles.userId))
		.where(and(eq(userRoles.roleId, roleId), matching(search), after(cursor)))
		.orderBy(asc(users.createdAt), asc(users.id))
		.limit(limit);
}

/** Gives or takes the role for one person, unless nothing would change. */
async function changeMember(
	ctx: RunCtx,
	tx: Transaction,
	role: typeof roles.$inferSelect,
	{ userId, member }: { userId: string; member: boolean },
): Promise<void> {
	await reachable(tx, ctx.access, userId);

	const values = { userId, roleId: role.id };
	const changed = member
		? await tx.insert(userRoles).values(values).onConflictDoNothing().returning()
		: await tx
				.delete(userRoles)
				.where(and(eq(userRoles.userId, userId), eq(userRoles.roleId, role.id)))
				.returning();

	if (changed.length === 0) return;

	await writeAudit(tx, ctx, {
		action: member ? "person.role_given" : "person.role_taken",
		target: { type: "user", id: userId },
		detail: {
			role: { id: role.id, name: role.name },
			reason: ctx.reason,
			sessionsEnded: await endSessions(tx, userId),
		},
	});
}

const changeMembersAction = registerAction({
	name: "role.change_members",
	schema: ChangeMembersInput,
	needs: () => [{ permission: "roles.manage" }],
	async needsSecondPerson(tx, { roleId }) {
		const [role] = await tx.select().from(roles).where(eq(roles.id, roleId));

		return isProtected(role?.permissions ?? []);
	},
	async execute(ctx, tx, { roleId, add, remove }): Promise<void> {
		const [role] = await tx.select().from(roles).where(eq(roles.id, roleId));

		if (!role || role.isEveryone) throw new AppError("NOT_FOUND", "There is no such role.");

		requireGiveable(ctx.access, role);

		for (const userId of new Set(add))
			await changeMember(ctx, tx, role, { userId, member: true });
		for (const userId of new Set(remove)) {
			await changeMember(ctx, tx, role, { userId, member: false });
		}

		await requireAnAdministrator(tx);
	},
});

/** Gives a role to several people, and takes it from others, all or none. */
export async function changeRoleMembers(ctx: ServiceCtx, input: unknown) {
	const { reason, ...change } = parseInput(ChangeMembersInput, input);

	if (change.add.some((id) => change.remove.includes(id))) {
		throw new AppError("BAD_REQUEST", "Somebody is on both lists.");
	}

	return requestOrRun(ctx, changeMembersAction, change, reason);
}

async function setDisabled(ctx: ServiceCtx, input: unknown, disabled: boolean): Promise<void> {
	const { userId, reason } = parseInput(PersonReasonInput, input);

	await changeAccess(ctx, "people.disable", undefined, async (tx, access) => {
		await reachable(tx, access, userId);
		await tx
			.update(users)
			.set({ disabledAt: disabled ? new Date() : null, updatedAt: new Date() })
			.where(eq(users.id, userId));
		await requireAnAdministrator(tx);

		await writeAudit(tx, ctx, {
			action: disabled ? "person.disabled" : "person.enabled",
			target: { type: "user", id: userId },
			detail: { reason, sessionsEnded: disabled ? await endSessions(tx, userId) : 0 },
		});
	});
}

export const disablePerson = (ctx: ServiceCtx, input: unknown) => setDisabled(ctx, input, true);
export const enablePerson = (ctx: ServiceCtx, input: unknown) => setDisabled(ctx, input, false);

export async function endPersonSessions(ctx: ServiceCtx, input: unknown): Promise<void> {
	const { userId, reason } = parseInput(PersonReasonInput, input);

	await changeAccess(ctx, "people.disable", undefined, async (tx, access) => {
		await reachable(tx, access, userId);
		await writeAudit(tx, ctx, {
			action: "person.sessions_ended",
			target: { type: "user", id: userId },
			detail: { reason, sessionsEnded: await endSessions(tx, userId) },
		});
	});
}

const resetAuthenticatorAction = registerAction({
	name: "person.reset_authenticator",
	schema: PersonReasonInput.omit("reason"),
	needs: () => [{ permission: "people.edit" }],
	/** Without their authenticator, somebody with power is easier to imitate. */
	async needsSecondPerson(tx, { userId }) {
		return holdsProtected(await loadAccess(tx, userId));
	},
	async execute(ctx, tx, { userId }): Promise<User> {
		const person = await reachable(tx, ctx.access, userId);

		if (!(await removeAuthenticator(tx, userId))) {
			throw new AppError("NOT_FOUND", "This person has no authenticator.");
		}

		await writeAudit(tx, ctx, {
			action: "person.authenticator_reset",
			target: { type: "user", id: userId },
			detail: { reason: ctx.reason, sessionsEnded: await endSessions(tx, userId) },
		});

		return person;
	},
	mail: ({ email }) => ({
		to: email,
		subject: "Your PaperWasp authenticator app was removed",
		text: "An administrator removed your authenticator app. Sign in with an email code, then set the app up again. If you did not ask for this, tell an administrator.",
	}),
});

/** For a lost phone. The person signs in by email afterwards and sets up a new one. */
export async function resetPersonAuthenticator(
	ctx: ServiceCtx,
	input: unknown,
): Promise<PendingApproval | undefined> {
	const { reason, ...target } = parseInput(PersonReasonInput, input);
	const result = await requestOrRun(ctx, resetAuthenticatorAction, target, reason);

	return "approvalId" in result ? result : undefined;
}
