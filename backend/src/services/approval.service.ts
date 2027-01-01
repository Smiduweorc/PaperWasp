import { and, desc, eq, isNull, lte, sql } from "drizzle-orm";
import { findAction, holds } from "../approvals/engine";
import { loadAccess } from "../auth/access";
import { authorize, changeAccess, refuse as refuseCaller, requireActor } from "../auth/authorize";
import type { Transaction } from "../auth/revocation";
import { approvals, users } from "../db/schema";
import { AppError, parseInput } from "../lib/errors";
import type { Mail } from "../lib/mailer";
import { ApprovalInput, ApproveInput, ListApprovalsInput, RefuseInput } from "../models/approval";
import { writeAudit } from "./audit.service";
import { type ServiceCtx, sendMail } from "./context";

export type Approval = typeof approvals.$inferSelect;

/** Requests nobody decided within 7 days. Safe to call at any time. */
export async function expireApprovals(
	tx: Transaction,
	ctx: Pick<ServiceCtx, "requestId">,
): Promise<number> {
	return tx.transaction(async (inner) => {
		const expired = await inner
			.update(approvals)
			.set({ status: "expired" })
			.where(and(eq(approvals.status, "pending"), lte(approvals.expiresAt, new Date())))
			.returning({ id: approvals.id, action: approvals.action });

		for (const { id, action } of expired) {
			await writeAudit(
				inner,
				{ actor: null, requestId: ctx.requestId },
				{
					action: "approval.expired",
					target: { type: "approval", id },
					detail: { action },
				},
			);
		}

		return expired.length;
	});
}

/** Newest first. */
export async function listApprovals(ctx: ServiceCtx, input: unknown): Promise<Approval[]> {
	const { mine, status, limit = 50, cursor } = parseInput(ListApprovalsInput, input);
	const actor = mine ? requireActor(ctx.actor) : await authorize(ctx, "approvals.decide");

	await expireApprovals(ctx.db, ctx);

	return ctx.db
		.select()
		.from(approvals)
		.where(
			and(
				mine ? eq(approvals.requestedById, actor.id) : undefined,
				status ? eq(approvals.status, status) : undefined,
				// In SQL, because a JavaScript Date drops the microseconds.
				cursor
					? sql`(${approvals.createdAt}, ${approvals.id}) < (select c.created_at, c.id from approvals c where c.id = ${cursor})`
					: undefined,
			),
		)
		.orderBy(desc(approvals.createdAt), desc(approvals.id))
		.limit(limit);
}

/** One request, for the person who asked and for those who may decide. */
export async function getApproval(ctx: ServiceCtx, input: unknown): Promise<Approval> {
	const { approvalId } = parseInput(ApprovalInput, input);
	const actor = requireActor(ctx.actor);

	await expireApprovals(ctx.db, ctx);

	const [approval] = await ctx.db.select().from(approvals).where(eq(approvals.id, approvalId));

	if (approval?.requestedById !== actor.id) await authorize(ctx, "approvals.decide");
	if (!approval) throw new AppError("NOT_FOUND", "There is no such request.");

	return approval;
}

/** Checked before the transaction: a refusal is recorded even though nothing else is. */
async function requireSomebodyElses(ctx: ServiceCtx, approvalId: string): Promise<void> {
	const actor = await authorize(ctx, "approvals.decide");
	const [found] = await ctx.db
		.select({ requestedById: approvals.requestedById })
		.from(approvals)
		.where(eq(approvals.id, approvalId));

	if (!found) throw new AppError("NOT_FOUND", "There is no such request.");
	if (found.requestedById === actor.id) {
		await refuseCaller(ctx, "approvals.decide", "Somebody else has to decide your request.");
	}
}

/** Locks the row, so that of two decisions made at once only the first counts. */
async function openRequest(tx: Transaction, approvalId: string): Promise<Approval> {
	const [approval] = await tx
		.select()
		.from(approvals)
		.where(eq(approvals.id, approvalId))
		.for("update");

	if (!approval) throw new AppError("NOT_FOUND", "There is no such request.");
	if (approval.status !== "pending") {
		throw new AppError("CONFLICT", `This request is already ${approval.status}.`);
	}
	if (approval.expiresAt <= new Date()) {
		throw new AppError("CONFLICT", "This request has expired.");
	}

	return approval;
}

async function decide(
	tx: Transaction,
	ctx: ServiceCtx,
	approval: Approval,
	decision: { status: "approved" | "refused"; reason: string | undefined; usableUntil?: Date },
): Promise<Approval> {
	const [decided] = await tx
		.update(approvals)
		.set({
			status: decision.status,
			decidedById: requireActor(ctx.actor).id,
			decisionReason: decision.reason,
			decidedAt: new Date(),
			usableUntil: decision.usableUntil,
		})
		.where(eq(approvals.id, approval.id))
		.returning();

	if (!decided) throw new AppError("INTERNAL", "Update returned no row");

	await writeAudit(tx, ctx, {
		action: `approval.${decision.status}`,
		target: { type: "approval", id: approval.id },
		detail: {
			action: approval.action,
			requestedById: approval.requestedById,
			reason: decision.reason,
		},
	});

	return decided;
}

/** Runs exactly the stored input. Null when the person who asked may no longer do it. */
async function runForRequester(
	tx: Transaction,
	ctx: ServiceCtx,
	approval: Approval,
): Promise<{ result: unknown } | null> {
	const action = findAction(approval.action);
	const input = parseInput(action.schema, approval.input);
	const [requester] = await tx
		.select({ id: users.id })
		.from(users)
		.where(and(eq(users.id, approval.requestedById), isNull(users.disabledAt)));

	if (!requester) return null;

	const access = await loadAccess(tx, requester.id);

	if (!holds(access, await action.needs(input, tx))) return null;

	try {
		// In a savepoint, so that the refusal can still be recorded in this transaction.
		const result = await tx.transaction((inner) =>
			action.execute(
				{
					actor: { id: requester.id, sessionId: null },
					requestId: ctx.requestId,
					approvalId: approval.id,
					access,
					reason: approval.reason,
				},
				inner,
				input,
			),
		);

		return { result };
	} catch (error) {
		if (error instanceof AppError && error.code === "FORBIDDEN") return null;

		throw error;
	}
}

export async function approve(ctx: ServiceCtx, input: unknown): Promise<Approval> {
	const { approvalId, reason } = parseInput(ApproveInput, input);

	await requireSomebodyElses(ctx, approvalId);

	let mail: Mail | undefined;
	const decided = await changeAccess(ctx, "approvals.decide", undefined, async (tx) => {
		const approval = await openRequest(tx, approvalId);

		const ran = await runForRequester(tx, ctx, approval);

		if (!ran) {
			return decide(tx, ctx, approval, {
				status: "refused",
				reason: "The person who asked may no longer do this.",
			});
		}

		const { usableForMs, ...action } = findAction(approval.action);
		mail = action.mail?.(ran.result);

		return decide(tx, ctx, approval, {
			status: "approved",
			reason,
			...(usableForMs && { usableUntil: new Date(Date.now() + usableForMs) }),
		});
	});

	// Thrown after the transaction, which has to keep the refusal.
	if (decided.status === "refused") {
		throw new AppError("FORBIDDEN", "Refused: the person who asked may no longer do this.");
	}
	if (mail) sendMail(ctx, mail);

	return decided;
}

export async function refuse(ctx: ServiceCtx, input: unknown): Promise<Approval> {
	const { approvalId, reason } = parseInput(RefuseInput, input);

	await requireSomebodyElses(ctx, approvalId);

	return changeAccess(ctx, "approvals.decide", undefined, async (tx) =>
		decide(tx, ctx, await openRequest(tx, approvalId), { status: "refused", reason }),
	);
}

export async function withdraw(ctx: ServiceCtx, input: unknown): Promise<void> {
	const { approvalId } = parseInput(ApprovalInput, input);
	const actor = requireActor(ctx.actor);

	await ctx.db.transaction(async (tx) => {
		const [withdrawn] = await tx
			.update(approvals)
			.set({ status: "withdrawn", decidedById: actor.id, decidedAt: new Date() })
			.where(
				and(
					eq(approvals.id, approvalId),
					eq(approvals.requestedById, actor.id),
					eq(approvals.status, "pending"),
				),
			)
			.returning({ action: approvals.action });

		if (!withdrawn) {
			throw new AppError("NOT_FOUND", "You have no open request with this id.");
		}

		await writeAudit(tx, ctx, {
			action: "approval.withdrawn",
			target: { type: "approval", id: approvalId },
			detail: { action: withdrawn.action },
		});
	});
}
