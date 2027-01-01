import { and, desc, eq, gt, isNotNull, isNull } from "drizzle-orm";
import { isRecent, requireActor } from "../auth/authorize";
import {
	confirmAuthenticator,
	createAuthenticator,
	finishChallenge,
	removeAuthenticator,
	replaceRecoveryCodes,
	startChallenge,
} from "../auth/codes";
import {
	can,
	DEPARTMENT_PERMISSIONS,
	ORGANISATION_PERMISSIONS,
	type Permission,
	PROTECTED_PERMISSIONS,
} from "../auth/permissions";
import type { Transaction } from "../auth/revocation";
import { endSessions, type IssuedSession, type Proof, startSession } from "../auth/sessions";
import { authenticators, sessions, users } from "../db/schema";
import { AppError, isUniqueViolation, parseInput } from "../lib/errors";
import {
	CodeInput,
	EmailInput,
	FinishChallengeInput,
	NameInput,
	SessionIdInput,
	StartConfirmInput,
} from "../models/account";
import { type AuditEntry, writeAudit } from "./audit.service";
import { type Actor, type ServiceCtx, sendMail } from "./context";
import { codeMail } from "./signIn.service";

async function hasAuthenticator(ctx: ServiceCtx, userId: string): Promise<boolean> {
	const [row] = await ctx.db
		.select({ userId: authenticators.userId })
		.from(authenticators)
		.where(and(eq(authenticators.userId, userId), isNotNull(authenticators.confirmedAt)));

	return row !== undefined;
}

/** Somebody with a protected role changes how they sign in where the user app cannot. */
const changesInPanel = (ctx: ServiceCtx, { access }: Actor): boolean =>
	ctx.surface === "user" &&
	access.roles.some(({ permissions }) =>
		permissions.some((permission) => PROTECTED_PERMISSIONS.has(permission)),
	);

/**
 * For changes to how a person signs in: every kind of code they have must be recent, so
 * that a browser left open is not enough to take the account over.
 */
async function requireRecentCodes(ctx: ServiceCtx): Promise<Actor> {
	const actor = requireActor(ctx.actor);
	// deploy/sql/roles.sql refuses it as well, so that a flaw in the user app stays there.
	if (changesInPanel(ctx, actor)) {
		throw new AppError(
			"FORBIDDEN",
			"You have an administrator role, so change this under Account in the admin panel.",
		);
	}

	const appNeeded = await hasAuthenticator(ctx, actor.id);

	if (!isRecent(actor.emailCodeAt) || (appNeeded && !isRecent(actor.authenticatorAt))) {
		throw new AppError(
			"CONFIRMATION_REQUIRED",
			appNeeded
				? "Confirm with an email code and an authenticator code first."
				: "Confirm with an email code first.",
		);
	}

	return actor;
}

/** Ends all the person's sessions and gives this browser a new one, with new tokens. */
async function renewSession(
	tx: Transaction,
	ctx: ServiceCtx,
	actor: Actor,
	entry: AuditEntry,
	proof: Partial<Proof> = {},
): Promise<IssuedSession> {
	// An administrator may have ended this session a moment ago. Then it gets no new one.
	const [live] = await tx
		.select({ id: sessions.id })
		.from(sessions)
		.where(and(eq(sessions.id, actor.sessionId), isNull(sessions.endedAt)))
		.for("update");

	if (!live) throw new AppError("UNAUTHORIZED", "Your session has ended. Sign in again.");

	const ended = await endSessions(tx, actor.id);

	await writeAudit(tx, ctx, {
		...entry,
		target: { type: "user", id: actor.id },
		detail: { ...entry.detail, sessionsEnded: ended },
	});

	const { emailCodeAt, authenticatorAt } = { ...actor, ...proof };

	return startSession(tx, actor.id, { emailCodeAt, authenticatorAt }, ctx);
}

export async function me(ctx: ServiceCtx) {
	const actor = requireActor(ctx.actor);
	const [user] = await ctx.db
		.select({
			id: users.id,
			email: users.email,
			name: users.name,
			apiKeysBlockedAt: users.apiKeysBlockedAt,
		})
		.from(users)
		.where(eq(users.id, actor.id));

	if (!user) throw new AppError("UNAUTHORIZED", "You must be signed in");

	const { apiKeysBlockedAt, ...shown } = user;
	const held = (list: readonly Permission[], departmentId?: string) =>
		list.filter((permission) => can(actor.access, permission, departmentId));

	return {
		...shown,
		hasAuthenticator: await hasAuthenticator(ctx, actor.id),
		signInChangesInPanel: changesInPanel(ctx, actor),
		permissions: held(ORGANISATION_PERMISSIONS),
		apiKeysBlocked: apiKeysBlockedAt !== null,
		roles: actor.access.roles.map(({ id, position }) => ({ id, position })),
		departments: actor.access.departmentIds.map((id) => ({
			id,
			permissions: held(DEPARTMENT_PERMISSIONS, id),
		})),
	};
}

export async function changeName(ctx: ServiceCtx, input: unknown): Promise<{ name: string }> {
	const actor = requireActor(ctx.actor);
	const { name } = parseInput(NameInput, input);

	await ctx.db.transaction(async (tx) => {
		const [old] = await tx
			.select({ name: users.name })
			.from(users)
			.where(eq(users.id, actor.id))
			.for("update");

		await tx.update(users).set({ name, updatedAt: new Date() }).where(eq(users.id, actor.id));
		await writeAudit(tx, ctx, {
			action: "account.name_changed",
			target: { type: "user", id: actor.id },
			detail: { from: old?.name, to: name },
		});
	});

	return { name };
}

/** Asks for a code again without signing out. Needed for protected actions. */
export async function startConfirm(
	ctx: ServiceCtx,
	input: unknown,
): Promise<{ challengeId: string }> {
	const actor = requireActor(ctx.actor);
	const { method } = parseInput(StartConfirmInput, input);
	const { challengeId, code } = await startChallenge(ctx.db, {
		purpose: "confirm",
		method,
		userId: actor.id,
		email: actor.email,
		surface: ctx.surface,
	});

	if (code) sendMail(ctx, codeMail(actor.email, code));

	return { challengeId };
}

export async function finishConfirm(ctx: ServiceCtx, input: unknown): Promise<void> {
	const actor = requireActor(ctx.actor);
	const { challengeId, code } = parseInput(FinishChallengeInput, input);
	const proven = await finishChallenge(ctx, "confirm", challengeId, code);

	if (typeof proven === "string" || proven.userId !== actor.id) {
		throw new AppError("BAD_REQUEST", "That code is wrong or has expired.");
	}

	const now = new Date();

	await ctx.db.transaction(async (tx) => {
		await tx
			.update(sessions)
			.set(proven.method === "email" ? { emailCodeAt: now } : { authenticatorAt: now })
			.where(and(eq(sessions.id, actor.sessionId), isNull(sessions.endedAt)));
		await writeAudit(tx, ctx, {
			action: "session.confirmed",
			detail: { method: proven.method },
		});
	});
}

/** The code goes to the new address, which proves that the person can read it. */
export async function startEmailChange(
	ctx: ServiceCtx,
	input: unknown,
): Promise<{ challengeId: string }> {
	const { email: typed } = parseInput(EmailInput, input);
	const actor = await requireRecentCodes(ctx);
	const email = typed.toLowerCase();
	const { challengeId, code } = await startChallenge(ctx.db, {
		purpose: "change_email",
		method: "email",
		userId: actor.id,
		email,
		surface: ctx.surface,
	});

	if (code) sendMail(ctx, codeMail(email, code));

	return { challengeId };
}

export async function finishEmailChange(ctx: ServiceCtx, input: unknown): Promise<IssuedSession> {
	const { challengeId, code } = parseInput(FinishChallengeInput, input);
	const actor = await requireRecentCodes(ctx);
	const proven = await finishChallenge(ctx, "change_email", challengeId, code);

	if (typeof proven === "string" || proven.userId !== actor.id) {
		throw new AppError("BAD_REQUEST", "That code is wrong or has expired.");
	}

	try {
		const session = await ctx.db.transaction(async (tx) => {
			await tx
				.update(users)
				.set({ email: proven.email, updatedAt: new Date() })
				.where(eq(users.id, actor.id));

			return renewSession(
				tx,
				ctx,
				actor,
				{
					action: "account.email_changed",
					detail: { from: actor.email, to: proven.email },
				},
				{ emailCodeAt: new Date() },
			);
		});

		sendMail(ctx, {
			to: actor.email,
			subject: "Your PaperWasp address was changed",
			text: "The email address of your account was changed. If you did not do this, tell an administrator at once.",
		});

		return session;
	} catch (error) {
		if (isUniqueViolation(error)) {
			throw new AppError("CONFLICT", "Another account uses that address.");
		}

		throw error;
	}
}

export async function startAuthenticator(
	ctx: ServiceCtx,
): Promise<{ secret: string; uri: string }> {
	const actor = await requireRecentCodes(ctx);

	if (await hasAuthenticator(ctx, actor.id)) {
		throw new AppError("CONFLICT", "Remove the current authenticator first.");
	}

	return createAuthenticator(ctx.db, actor.id, actor.email);
}

export async function finishAuthenticator(
	ctx: ServiceCtx,
	input: unknown,
): Promise<{ session: IssuedSession; recoveryCodes: string[] }> {
	const { code } = parseInput(CodeInput, input);
	const actor = await requireRecentCodes(ctx);

	return ctx.db.transaction(async (tx) => {
		if (!(await confirmAuthenticator(tx, actor.id, code))) {
			throw new AppError("BAD_REQUEST", "That code is wrong. Wait for the next one.");
		}

		return {
			recoveryCodes: await replaceRecoveryCodes(tx, actor.id),
			session: await renewSession(
				tx,
				ctx,
				actor,
				{ action: "account.authenticator_added" },
				{ authenticatorAt: new Date() },
			),
		};
	});
}

export async function dropAuthenticator(ctx: ServiceCtx): Promise<IssuedSession> {
	const actor = await requireRecentCodes(ctx);

	return ctx.db.transaction(async (tx) => {
		if (!(await removeAuthenticator(tx, actor.id))) {
			throw new AppError("NOT_FOUND", "There is no authenticator to remove.");
		}

		return renewSession(
			tx,
			ctx,
			actor,
			{ action: "account.authenticator_removed" },
			{ authenticatorAt: null },
		);
	});
}

export async function newRecoveryCodes(
	ctx: ServiceCtx,
): Promise<{ session: IssuedSession; recoveryCodes: string[] }> {
	const actor = await requireRecentCodes(ctx);

	if (!(await hasAuthenticator(ctx, actor.id))) {
		throw new AppError("BAD_REQUEST", "Set up an authenticator first.");
	}

	return ctx.db.transaction(async (tx) => ({
		recoveryCodes: await replaceRecoveryCodes(tx, actor.id),
		session: await renewSession(tx, ctx, actor, { action: "account.recovery_codes_replaced" }),
	}));
}

export async function listSessions(ctx: ServiceCtx) {
	const actor = requireActor(ctx.actor);
	const rows = await ctx.db
		.select({
			id: sessions.id,
			userAgent: sessions.userAgent,
			createdAt: sessions.createdAt,
			lastUsedAt: sessions.lastUsedAt,
			expiresAt: sessions.expiresAt,
		})
		.from(sessions)
		.where(
			and(
				eq(sessions.userId, actor.id),
				isNull(sessions.endedAt),
				gt(sessions.expiresAt, new Date()),
			),
		)
		.orderBy(desc(sessions.lastUsedAt))
		.limit(100);

	return rows.map((row) => ({ ...row, current: row.id === actor.sessionId }));
}

export async function endSession(ctx: ServiceCtx, input: unknown): Promise<void> {
	const actor = requireActor(ctx.actor);
	const { sessionId } = parseInput(SessionIdInput, input);

	await ctx.db.transaction(async (tx) => {
		if ((await endSessions(tx, actor.id, { only: sessionId })) === 0) {
			throw new AppError("NOT_FOUND", "That session has already ended.");
		}

		await writeAudit(tx, ctx, {
			action: "session.ended",
			target: { type: "session", id: sessionId },
		});
	});
}

export async function endOtherSessions(ctx: ServiceCtx): Promise<{ ended: number }> {
	const actor = requireActor(ctx.actor);

	return ctx.db.transaction(async (tx) => {
		const ended = await endSessions(tx, actor.id, { except: actor.sessionId });

		await writeAudit(tx, ctx, { action: "session.others_ended", detail: { ended } });

		return { ended };
	});
}
