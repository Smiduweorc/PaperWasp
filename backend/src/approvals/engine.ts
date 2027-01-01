import type { Type } from "arktype";
import {
	and,
	asc,
	count,
	countDistinct,
	eq,
	gt,
	isNull,
	ne,
	or,
	sql,
	TransactionRollbackError,
} from "drizzle-orm";
import { authorize, changeAccess, requireActor } from "../auth/authorize";
import { type Access, can, type Permission } from "../auth/permissions";
import type { Transaction } from "../auth/revocation";
import { env } from "../config/env";
import { approvals, roles, userRoles, users } from "../db/schema";
import { AppError, parseInput } from "../lib/errors";
import type { Mail } from "../lib/mailer";
import { type AuditCtx, writeAudit } from "../services/audit.service";
import { type ServiceCtx, sendMail } from "../services/context";
import { effectiveSettings } from "../settings/settings";

const PENDING_FOR_MS = 7 * 24 * 60 * 60_000;
const MAX_PENDING_PER_PERSON = 100;
const MAX_MAILED = 100;
/** Asking and withdrawing again and again must not fill the approvers' inboxes. */
const MAILED_REQUESTS_PER_HOUR = 5;

export interface Need {
	permission: Permission;
	departmentId?: string;
}

/** What an action runs with. After an approval, the actor is still the person who asked. */
export interface RunCtx extends AuditCtx {
	/** The requester's rights, read in this transaction. */
	access: Access;
	reason: string | undefined;
}

export interface Action<S extends Type = Type, R = unknown> {
	/** Stored with each request, so it can never be renamed. */
	name: string;
	/** Its output is stored and shown to approvers: no secrets, and no morphs. */
	schema: S;
	/** Rights the requester needs when asking, and again when it runs. */
	needs(input: S["infer"], tx: Transaction): [Need, ...Need[]] | Promise<[Need, ...Need[]]>;
	/** Left out: always. */
	needsSecondPerson?(tx: Transaction, input: S["infer"]): Promise<boolean>;
	/** The approval can be used this long, see usableApproval. */
	usableForMs?: number;
	/**
	 * Changes the database only, through `tx`. It also runs when a request is made, and is
	 * then rolled back, so that nobody can ask for something that would fail.
	 */
	execute(ctx: RunCtx, tx: Transaction, input: S["infer"]): Promise<R>;
	/** Sent once the change is committed, also when that is days later. */
	mail?(result: R): Mail | undefined;
}

export interface PendingApproval {
	approvalId: string;
}

const actions = new Map<string, Action>();

export function registerAction<S extends Type, R>(action: Action<S, R>): Action<S, R> {
	if (actions.has(action.name)) throw new Error(`Two actions are called ${action.name}`);

	actions.set(action.name, action as unknown as Action);

	return action;
}

export function findAction(name: string): Action {
	const action = actions.get(name);

	if (!action) throw new Error(`No action is called ${name}`);

	return action;
}

export const holds = (access: Access, needs: readonly Need[]): boolean =>
	needs.every(({ permission, departmentId }) => can(access, permission, departmentId));

/** Otherwise an administrator could disable the others first and then act alone. */
const STILL_COUNTS_DAYS = 7;

async function twoCanApprove(tx: Transaction): Promise<boolean> {
	const [row] = await tx
		.select({ people: countDistinct(users.id) })
		.from(users)
		.innerJoin(userRoles, eq(userRoles.userId, users.id))
		.innerJoin(roles, eq(roles.id, userRoles.roleId))
		.where(
			and(
				or(
					isNull(users.disabledAt),
					sql`${users.disabledAt} > now() - make_interval(days => ${STILL_COUNTS_DAYS})`,
				),
				sql`${roles.permissions} && array['approvals.decide', 'administrator']`,
			),
		);

	return (row?.people ?? 0) >= 2;
}

async function needsApproval(tx: Transaction, action: Action, input: unknown): Promise<boolean> {
	if (action.needsSecondPerson && !(await action.needsSecondPerson(tx, input))) return false;

	const { twoPersonApproval } = await effectiveSettings(tx, null);

	return twoPersonApproval === "auto" && (await twoCanApprove(tx));
}

async function rehearse(tx: Transaction, run: (tx: Transaction) => Promise<unknown>) {
	try {
		await tx.transaction(async (inner) => {
			await run(inner);
			inner.rollback();
		});
	} catch (error) {
		if (!(error instanceof TransactionRollbackError)) throw error;
	}
}

/** Asking twice for the same thing gives the request that is already open. */
async function store(
	tx: Transaction,
	ctx: ServiceCtx,
	action: Action,
	input: Record<string, unknown>,
	reason: string | undefined,
): Promise<PendingApproval & { isNew: boolean }> {
	if (!reason) {
		throw new AppError("BAD_REQUEST", "A second person has to approve this. Give a reason.");
	}

	const { id: requestedById } = requireActor(ctx.actor);
	const open = await tx
		.select({
			id: approvals.id,
			same: sql<boolean>`${approvals.action} = ${action.name} and ${approvals.input} = ${JSON.stringify(input)}::jsonb`,
		})
		.from(approvals)
		.where(
			and(
				eq(approvals.requestedById, requestedById),
				eq(approvals.status, "pending"),
				gt(approvals.expiresAt, new Date()),
			),
		);
	const same = open.find((row) => row.same);

	if (same) return { approvalId: same.id, isNew: false };
	if (open.length >= MAX_PENDING_PER_PERSON) {
		throw new AppError("CONFLICT", "You have too many open requests. Withdraw some first.");
	}

	const [created] = await tx
		.insert(approvals)
		.values({
			action: action.name,
			input,
			reason,
			requestedById,
			expiresAt: new Date(Date.now() + PENDING_FOR_MS),
		})
		.returning({ id: approvals.id });

	if (!created) throw new AppError("INTERNAL", "Insert returned no row");

	await writeAudit(tx, ctx, {
		action: "approval.requested",
		target: { type: "approval", id: created.id },
		detail: { action: action.name, input, reason },
	});

	return { approvalId: created.id, isNew: true };
}

/** Without this email, a request waits until somebody opens the page. */
async function mailApprovers(ctx: ServiceCtx, approvalId: string): Promise<void> {
	const { id: askedById } = requireActor(ctx.actor);
	const [recent] = await ctx.db
		.select({ requests: count() })
		.from(approvals)
		.where(
			and(
				eq(approvals.requestedById, askedById),
				gt(approvals.createdAt, sql`now() - interval '1 hour'`),
			),
		);

	const requests = recent?.requests ?? 0;
	if (requests > MAILED_REQUESTS_PER_HOUR) return;

	const isLast = requests === MAILED_REQUESTS_PER_HOUR;

	const [asker] = await ctx.db
		.select({ name: users.name, email: users.email })
		.from(users)
		.where(eq(users.id, askedById));
	const approvers = await ctx.db
		.selectDistinct({ email: users.email })
		.from(users)
		.innerJoin(userRoles, eq(userRoles.userId, users.id))
		.innerJoin(roles, eq(roles.id, userRoles.roleId))
		.where(
			and(
				isNull(users.disabledAt),
				ne(users.id, askedById),
				sql`${roles.permissions} && array['approvals.decide', 'administrator']`,
			),
		)
		.orderBy(asc(users.email))
		.limit(MAX_MAILED);

	for (const { email } of approvers) {
		sendMail(ctx, {
			to: email,
			subject: "A change is waiting for your approval",
			text: `Somebody asked for a change that needs a second person: "${asker?.name}" (${asker?.email}). See what it is, and approve or refuse it:\n\n${env.ADMIN_URL}/approvals/${approvalId}\n\nThe request ends after 7 days.${isLast ? " You get no more emails about requests from this person for up to an hour. Look under Approvals." : ""}`,
		});
	}
}

/**
 * Runs the action now, or stores it for a second person and returns the request's id.
 * Throws when the caller may not do it, or when it could not run as things are.
 */
export async function requestOrRun<S extends Type, R>(
	ctx: ServiceCtx,
	action: Action<S, R>,
	input: unknown,
	reason?: string,
): Promise<R | PendingApproval> {
	const parsed = parseInput(action.schema, input);
	const [first, ...others] = await action.needs(parsed, ctx.db);

	for (const need of others) await authorize(ctx, need.permission, need.departmentId);

	let ran: { result: R } | undefined;
	let asked: string | undefined;
	const answer = await changeAccess(
		ctx,
		first.permission,
		first.departmentId,
		async (tx, access) => {
			if (!holds(access, others)) {
				throw new AppError("FORBIDDEN", "Your permissions have just changed.");
			}

			const run = (within: Transaction) =>
				action.execute({ ...ctx, access, reason }, within, parsed);
			const stored = action as unknown as Action;

			if (!(await needsApproval(tx, stored, parsed))) {
				ran = { result: await run(tx) };

				return ran.result;
			}

			await rehearse(tx, run);

			const input = parsed as Record<string, unknown>;
			const { approvalId, isNew } = await store(tx, ctx, stored, input, reason);
			if (isNew) asked = approvalId;

			return { approvalId };
		},
	);
	const mail = ran && action.mail?.(ran.result);
	if (mail) sendMail(ctx, mail);
	if (asked) {
		// The request is stored by now, so a problem with the mail must not look like a failure.
		await mailApprovers(ctx, asked).catch((err: unknown) =>
			ctx.log.error({ event: "mail.failed", err }, "approvers were not told"),
		);
	}

	return answer;
}

/** The approval that lets this person use the action on this input now, if one is left. */
export async function usableApproval(
	tx: Pick<Transaction, "select">,
	{ action, input, requestedById }: { action: string; input: unknown; requestedById: string },
) {
	const [found] = await tx
		.select()
		.from(approvals)
		.where(
			and(
				eq(approvals.requestedById, requestedById),
				eq(approvals.action, action),
				eq(approvals.status, "approved"),
				gt(approvals.usableUntil, new Date()),
				sql`${approvals.input} = ${JSON.stringify(input)}::jsonb`,
				sql`not exists (select from api_keys k where k.approval_id = approvals.id)`,
			),
		)
		.limit(1);

	return found;
}
