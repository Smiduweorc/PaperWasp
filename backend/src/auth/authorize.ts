import { sql } from "drizzle-orm";
import { AppError } from "../lib/errors";
import { LOCKS } from "../lib/locks";
import { writeAudit } from "../services/audit.service";
import type { Actor, ServiceCtx } from "../services/context";
import { loadAccess } from "./access";
import { CONFIRMED_FOR_MS } from "./lifetimes";
import { type Access, can, type Permission, PROTECTED_PERMISSIONS } from "./permissions";
import type { Transaction } from "./revocation";

/** A stolen or forgotten session is not enough for this: it needs a code typed just now. */
export function requireRecentCode(actor: Actor): void {
	if (!isRecent(actor.emailCodeAt) && !isRecent(actor.authenticatorAt)) {
		throw new AppError("CONFIRMATION_REQUIRED", "Confirm with a code first.");
	}
}

export function requireActor(actor: Actor | null): Actor {
	if (!actor) throw new AppError("UNAUTHORIZED", "You must be signed in");

	return actor;
}

export const isRecent = (at: Date | null): boolean =>
	at !== null && Date.now() - at.getTime() < CONFIRMED_FOR_MS;

/** Refusals are recorded, so that somebody trying doors shows up in the audit trail. */
export async function refuse(ctx: ServiceCtx, action: string, why: string): Promise<never> {
	await writeAudit(ctx.db, ctx, { action, result: "refused", detail: { why } });

	throw new AppError("FORBIDDEN", why);
}

/** The check every service starts with. */
export async function authorize(
	ctx: ServiceCtx,
	permission: Permission,
	departmentId?: string,
): Promise<Actor> {
	if (ctx.service) {
		return refuse(ctx, permission, "An API key cannot do this. A person has to sign in.");
	}

	const actor = requireActor(ctx.actor);

	if (!can(actor.access, permission, departmentId)) {
		return refuse(ctx, permission, `You need the permission "${permission}".`);
	}

	if (
		PROTECTED_PERMISSIONS.has(permission) &&
		!(isRecent(actor.emailCodeAt) && isRecent(actor.authenticatorAt))
	) {
		throw new AppError(
			"CONFIRMATION_REQUIRED",
			"Confirm with an email code and an authenticator code first.",
		);
	}

	return actor;
}

/** Who owns what a call creates. Exactly one of the two is set. */
export interface Owner {
	ownerId: string | null;
	serviceAccountId: string | null;
}

export function callerOwner(ctx: ServiceCtx): Owner {
	return ctx.service
		? { ownerId: ctx.service.userId, serviceAccountId: ctx.service.serviceAccountId }
		: { ownerId: requireActor(ctx.actor).id, serviceAccountId: null };
}

export function owns(ctx: ServiceCtx, owner: Owner): boolean {
	if (!ctx.service && !ctx.actor) return false;

	const caller = callerOwner(ctx);

	return caller.ownerId === owner.ownerId && caller.serviceAccountId === owner.serviceAccountId;
}

/** May the caller do this in the department? For people and for systems with an API key. */
export function callerCan(ctx: ServiceCtx, permission: Permission, departmentId: string): boolean {
	const { service, actor } = ctx;

	if (service)
		return service.departmentId === departmentId && service.permissions.includes(permission);

	return actor !== null && can(actor.access, permission, departmentId);
}

/** authorize() for the calls that API keys may make too. */
export async function authorizeCaller(
	ctx: ServiceCtx,
	permission: Permission,
	departmentId: string,
): Promise<Owner> {
	if (!ctx.service) await authorize(ctx, permission, departmentId);
	else if (!callerCan(ctx, permission, departmentId)) {
		await refuse(ctx, permission, `This key does not have the permission "${permission}".`);
	}

	return callerOwner(ctx);
}

/**
 * For changes to roles, people's roles and people's status. They run one at a time and
 * read the caller's rights again, so two administrators cannot remove each other at once
 * and nobody finishes a change after losing the right to make it.
 */
export async function changeAccess<T>(
	ctx: ServiceCtx,
	permission: Permission,
	departmentId: string | undefined,
	change: (tx: Transaction, access: Access) => Promise<T>,
): Promise<T> {
	const actor = await authorize(ctx, permission, departmentId);

	return ctx.db.transaction(async (tx) => {
		await tx.execute(sql`select pg_advisory_xact_lock(${LOCKS.access})`);

		const access = await loadAccess(tx, actor.id);

		if (!can(access, permission, departmentId)) {
			throw new AppError("FORBIDDEN", "Your permissions have just changed.");
		}

		return change(tx, access);
	});
}
