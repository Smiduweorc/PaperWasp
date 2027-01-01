import { and, eq, isNull } from "drizzle-orm";
import { requireActor } from "../auth/authorize";
import { finishChallenge, startChallenge } from "../auth/codes";
import { endSessions, type IssuedSession, startSession } from "../auth/sessions";
import { users } from "../db/schema";
import { AppError, parseInput } from "../lib/errors";
import { count } from "../lib/metrics";
import { FinishChallengeInput, StartSignInInput } from "../models/account";
import { writeAudit } from "./audit.service";
import { type ServiceCtx, sendMail } from "./context";

export const codeMail = (to: string, code: string) => ({
	to,
	subject: "Your PaperWasp code",
	text: `Your code is ${code}. You can use it once in the next 10 minutes.\n\nIf you did not ask for this code, someone entered your email address. Do not give the code to anyone.`,
});

/** Answers the same whether or not the address has an account. */
export async function startSignIn(
	ctx: ServiceCtx,
	input: unknown,
): Promise<{ challengeId: string }> {
	const { email: typed, method } = parseInput(StartSignInInput, input);
	const email = typed.toLowerCase();

	const [user] = await ctx.db
		.select({ id: users.id })
		.from(users)
		.where(and(eq(users.email, email), isNull(users.disabledAt)));

	const { challengeId, code } = await startChallenge(ctx.db, {
		purpose: "sign_in",
		method,
		userId: user?.id ?? null,
		email,
		surface: ctx.surface,
	});

	if (code) sendMail(ctx, codeMail(email, code));

	return { challengeId };
}

export async function finishSignIn(ctx: ServiceCtx, input: unknown): Promise<IssuedSession> {
	const { challengeId, code } = parseInput(FinishChallengeInput, input);
	// deploy/sql/roles.sql hides their authenticators from the user app.
	const hint = ctx.surface === "user" ? " Administrators sign in here with a code by email." : "";
	const proven = await finishChallenge(ctx, "sign_in", challengeId, code);

	if (typeof proven === "string") {
		// Made-up ids are only counted: anybody could fill the audit trail with them.
		count("paperwasp_sign_ins_refused_total", { reason: proven });
		if (proven === "wrong") {
			await writeAudit(ctx.db, ctx, {
				action: "session.started",
				result: "refused",
				target: { type: "sign_in_attempt", id: challengeId },
			});
		}

		throw new AppError("UNAUTHORIZED", `That code is wrong or has expired.${hint}`);
	}

	return ctx.db.transaction(async (tx) => {
		// Locked, so that disabling the person waits and then ends this session too.
		const [user] = await tx
			.select({ id: users.id })
			.from(users)
			.where(
				and(
					eq(users.id, proven.userId),
					eq(users.email, proven.email),
					isNull(users.disabledAt),
				),
			)
			.for("update");

		if (!user) throw new AppError("UNAUTHORIZED", "That code is wrong or has expired.");

		const now = new Date();
		const session = await startSession(
			tx,
			user.id,
			{
				emailCodeAt: proven.method === "email" ? now : null,
				authenticatorAt: proven.method === "authenticator" ? now : null,
			},
			ctx,
		);

		await writeAudit(tx, ctx, {
			action: "session.started",
			actorId: user.id,
			sessionId: session.sessionId,
			detail: { method: proven.method },
		});

		return session;
	});
}

export async function signOut(ctx: ServiceCtx): Promise<void> {
	const actor = requireActor(ctx.actor);

	await ctx.db.transaction(async (tx) => {
		await endSessions(tx, actor.id, { only: actor.sessionId });
		await writeAudit(tx, ctx, { action: "session.ended" });
	});
}
