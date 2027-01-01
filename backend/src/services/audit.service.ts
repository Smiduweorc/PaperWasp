import { and, asc, desc, eq, getTableColumns, gte, lt, notInArray, SQL, sql } from "drizzle-orm";
import { verifierFrom } from "../audit/config";
import { eventLine, selectExact } from "../audit/events";
import { type Verification, verifySeals } from "../audit/verify";
import { authorize, requireActor } from "../auth/authorize";
import { can } from "../auth/permissions";
import type { Transaction } from "../auth/revocation";
import { env } from "../config/env";
import { auditEvents, auditSeals } from "../db/schema";
import { AppError, parseInput } from "../lib/errors";
import {
	type AuditFilter,
	ExportAuditInput,
	ListAuditInput,
	VerifyAuditInput,
} from "../models/audit";
import type { ServiceCtx } from "./context";

export interface AuditEntry {
	action: string;
	result?: "allowed" | "refused";
	target?: { type: string; id: string };
	departmentId?: string;
	/** Old and new values. Never a code, a key or a secret. */
	detail?: Record<string, unknown>;
	/** For sign-in, where the context has no actor yet. */
	actorId?: string;
	sessionId?: string;
}

/** The part of a call that the trail records. */
export interface AuditCtx {
	/** No session when the action runs after an approval: the person may have left. */
	actor: { id: string; sessionId: string | null } | null;
	service?: { keyId: string; userId: string | null; serviceAccountId: string | null } | null;
	address?: string | null;
	requestId: string;
	/** Set when a second person let this happen. */
	approvalId?: string;
}

/** Pass the transaction of the change: if this cannot be written, the change must not happen. */
export async function writeAudit(tx: Transaction, ctx: AuditCtx, entry: AuditEntry): Promise<void> {
	await tx.insert(auditEvents).values({
		requestId: ctx.requestId,
		actorId: entry.actorId ?? ctx.actor?.id ?? ctx.service?.userId ?? null,
		serviceAccountId: ctx.service?.serviceAccountId ?? null,
		apiKeyId: ctx.service?.keyId ?? null,
		address: ctx.address ?? null,
		sessionId: entry.sessionId ?? ctx.actor?.sessionId ?? null,
		action: entry.action,
		result: entry.result ?? "allowed",
		targetType: entry.target?.type,
		targetId: entry.target?.id,
		departmentId: entry.departmentId,
		detail: { ...entry.detail, ...(ctx.approvalId && { approvalId: ctx.approvalId }) },
	});
}

const MAX_EXPORT_DAYS = 31;
const MAX_EXPORT_EVENTS = 1_000_000;
const EXPORT_PAGE = 1_000;
const MAX_SEALS_PER_CHECK = 1_000;
const DAY_MS = 24 * 60 * 60_000;

function matching(filter: AuditFilter & { from?: string; to?: string }): SQL[] {
	return [
		filter.departmentId && eq(auditEvents.departmentId, filter.departmentId),
		filter.actorId && eq(auditEvents.actorId, filter.actorId),
		filter.targetId && eq(auditEvents.targetId, filter.targetId),
		filter.action && eq(auditEvents.action, filter.action),
		filter.result && eq(auditEvents.result, filter.result),
		filter.from && gte(auditEvents.at, new Date(filter.from)),
		filter.to && lt(auditEvents.at, new Date(filter.to)),
	].filter((condition) => condition instanceof SQL);
}

const { xid: _xid, ...LISTED } = getTableColumns(auditEvents);

const LOOKS = ["audit.viewed", "audit.verified"];

/**
 * Newest first. Looking at the trail is recorded as well. Who may only see one
 * department's events has to name it.
 */
export async function listAudit(ctx: ServiceCtx, input: unknown) {
	const { limit = 50, cursor, withoutLooks, ...filter } = parseInput(ListAuditInput, input);
	const { departmentId } = filter;

	if (departmentId && !can(requireActor(ctx.actor).access, "audit.view_all")) {
		await authorize(ctx, "audit.view_department", departmentId);
	} else {
		await authorize(ctx, "audit.view_all");
	}

	return ctx.db.transaction(async (tx) => {
		const conditions = matching(filter);

		if (withoutLooks) conditions.push(notInArray(auditEvents.action, LOOKS));

		if (cursor) {
			const [last] = await tx
				.select({ id: auditEvents.id })
				.from(auditEvents)
				.where(and(eq(auditEvents.id, cursor), ...conditions));

			if (!last) throw new AppError("BAD_REQUEST", "Unknown cursor.");

			// In SQL, because a JavaScript Date drops the microseconds.
			conditions.push(
				sql`(${auditEvents.at}, ${auditEvents.id}) < (select c.at, c.id from audit_events c where c.id = ${cursor})`,
			);
		}

		const rows = await tx
			.select(LISTED)
			.from(auditEvents)
			.where(and(...conditions))
			.orderBy(desc(auditEvents.at), desc(auditEvents.id))
			.limit(limit);

		await writeAudit(tx, ctx, {
			action: "audit.viewed",
			...(departmentId && { departmentId }),
			detail: { ...filter, limit },
		});

		return rows;
	});
}

/**
 * JSON Lines, oldest first, in the same form as in the sealed archive. The export is
 * recorded before the first line leaves.
 */
export async function exportAudit(
	ctx: ServiceCtx,
	input: unknown,
): Promise<AsyncGenerator<string>> {
	const filter = parseInput(ExportAuditInput, input);
	const days = (Date.parse(filter.to) - Date.parse(filter.from)) / DAY_MS;

	await authorize(ctx, "audit.export");

	if (days <= 0 || days > MAX_EXPORT_DAYS) {
		throw new AppError("BAD_REQUEST", `Export between 1 second and ${MAX_EXPORT_DAYS} days.`);
	}

	const [tooMany] = await ctx.db
		.select({ id: auditEvents.id })
		.from(auditEvents)
		.where(and(...matching(filter)))
		.offset(MAX_EXPORT_EVENTS)
		.limit(1);

	if (tooMany) {
		throw new AppError("BAD_REQUEST", "More than 1,000,000 events. Choose a shorter time.");
	}

	await writeAudit(ctx.db, ctx, {
		action: "audit.exported",
		...(filter.departmentId && { departmentId: filter.departmentId }),
		detail: filter,
	});

	return exportedLines(ctx, filter);
}

async function* exportedLines(
	ctx: ServiceCtx,
	filter: typeof ExportAuditInput.infer,
): AsyncGenerator<string> {
	let after: unknown;

	for (let sent = 0; sent < MAX_EXPORT_EVENTS; sent += EXPORT_PAGE) {
		const rows = await selectExact(ctx.db)
			.where(
				and(
					...matching(filter),
					after
						? sql`(${auditEvents.at}, ${auditEvents.id}) > (select c.at, c.id from audit_events c where c.id = ${after})`
						: undefined,
				),
			)
			.orderBy(asc(auditEvents.at), asc(auditEvents.id))
			.limit(EXPORT_PAGE);

		if (rows.length > 0) yield rows.map((row) => `${eventLine(row)}\n`).join("");
		if (rows.length < EXPORT_PAGE) return;

		after = rows.at(-1)?.id;
	}
}

/** Read at startup, so that a malformed key stops the server instead of a later check. */
const configured = verifierFrom(env);

/** Enough to say "too many". */
const UNSEALED_COUNT_LIMIT = 100_000;

/** How many events are sealed, and how many wait. Without a sealer they all wait. */
export async function auditState(ctx: ServiceCtx) {
	await authorize(ctx, "audit.view_all");

	const [lastSeal] = await ctx.db
		.select({
			number: auditSeals.number,
			createdAt: auditSeals.createdAt,
			eventCount: auditSeals.eventCount,
			toXid: auditSeals.toXid,
		})
		.from(auditSeals)
		.orderBy(desc(auditSeals.number))
		.limit(1);
	const unsealed = await ctx.db.$count(
		ctx.db
			.select({ id: auditEvents.id })
			.from(auditEvents)
			.where(gte(auditEvents.xid, lastSeal?.toXid ?? 0n))
			.limit(UNSEALED_COUNT_LIMIT)
			.as("unsealed"),
	);
	const { toXid: _toXid, ...shown } = lastSeal ?? { toXid: 0n };

	return {
		lastSeal: lastSeal ? (shown as Omit<typeof lastSeal, "toXid">) : null,
		unsealedEvents: unsealed,
		configured: configured !== undefined,
	};
}

/** Recomputes up to 1,000 seals, and names the first that does not match. */
export async function verifyAudit(
	ctx: ServiceCtx,
	input: unknown,
	verifier = configured,
): Promise<Verification> {
	const { from, to } = parseInput(VerifyAuditInput, input);

	await authorize(ctx, "audit.view_all");

	if (to < from || to - from >= MAX_SEALS_PER_CHECK) {
		throw new AppError("BAD_REQUEST", `Check 1 to ${MAX_SEALS_PER_CHECK} seals at a time.`);
	}
	if (!verifier) {
		throw new AppError("UNAVAILABLE", "The audit archive is not set up for this server.");
	}

	const result = await verifySeals({ db: ctx.db, ...verifier }, { from, to });

	await writeAudit(ctx.db, ctx, { action: "audit.verified", detail: { from, to, ...result } });

	return result;
}
