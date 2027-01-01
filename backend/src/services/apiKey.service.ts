import { and, asc, count, eq, gt, isNull } from "drizzle-orm";
import { loadAccess } from "../auth/access";
import { newApiKey, rangesInside } from "../auth/apiKeys";
import { authorize, requireActor, requireRecentCode } from "../auth/authorize";
import { can, canActOn, notGrantable, type Permission } from "../auth/permissions";
import type { Transaction } from "../auth/revocation";
import { apiKeys, departments, users } from "../db/schema";
import { AppError, isUniqueViolation, parseInput } from "../lib/errors";
import {
	BlockKeysInput,
	CreateKeyInput,
	KeyInput,
	PersonKeysInput,
	RegenerateKeyInput,
	UpdateKeyInput,
} from "../models/serviceAccounts";
import { writeAudit } from "./audit.service";
import type { ServiceCaller, ServiceCtx } from "./context";
import { serviceKeyApproval, tellLeads } from "./serviceKeyApproval";

const DAY_MS = 24 * 60 * 60_000;
const MAX_OWN_KEYS = 20;
/** These need a person who is there, with their own codes. */
const NOT_FOR_KEYS: ReadonlySet<Permission> = new Set<Permission>([
	"files.open_others",
	"department.members",
	"department.webhooks",
	"department.overrides",
	"department.service_accounts",
]);

type KeyRow = typeof apiKeys.$inferSelect;
type Holder = Pick<KeyRow, "serviceAccountId" | "userId" | "departmentId"> & {
	approvalId?: string | undefined;
};
type Settings = Omit<typeof CreateKeyInput.infer, "departmentId">;

/** For the program that holds the key, so that it can test it and find its department. */
export async function currentKey(db: ServiceCtx["db"], { keyId, permissions }: ServiceCaller) {
	const [key] = await db
		.select({
			id: apiKeys.id,
			name: apiKeys.name,
			department: { id: departments.id, name: departments.name },
			expiresAt: apiKeys.expiresAt,
		})
		.from(apiKeys)
		.innerJoin(departments, eq(departments.id, apiKeys.departmentId))
		.where(eq(apiKeys.id, keyId));

	if (!key) throw new AppError("UNAUTHORIZED", "This key does not exist any more.");

	return { kind: "api_key" as const, ...key, permissions: [...permissions] };
}

/** In an answer, `approvalId` means that something still waits for approval. */
export function keyView({ keyHash: _hash, approvalId: _approvalId, ...key }: KeyRow) {
	return key;
}

/** Nobody can give a key more than they may do themselves. */
export function requireAllowed(
	ctx: ServiceCtx,
	permissions: readonly Permission[],
	departmentId: string,
): void {
	const forbidden = permissions.filter((permission) => NOT_FOR_KEYS.has(permission));

	if (forbidden.length > 0) {
		throw new AppError("BAD_REQUEST", `A key cannot have: ${forbidden.join(", ")}.`);
	}

	const missing = notGrantable(requireActor(ctx.actor).access, permissions, departmentId);

	if (missing.length > 0) {
		throw new AppError(
			"FORBIDDEN",
			`You can only give permissions you have: ${missing.join(", ")}.`,
		);
	}
}

export async function insertKey(
	tx: Transaction,
	ctx: ServiceCtx,
	{ serviceAccountId, userId, departmentId, approvalId }: Holder,
	{ name, permissions, allowedRanges, days }: Settings,
) {
	const { key, prefix, keyHash } = newApiKey();
	const [row] = await tx
		.insert(apiKeys)
		.values({
			serviceAccountId,
			userId,
			departmentId,
			approvalId,
			name,
			prefix,
			keyHash,
			permissions: [...new Set(permissions)],
			allowedRanges,
			expiresAt: new Date(Date.now() + days * DAY_MS),
		})
		.returning()
		.catch((error: unknown) => {
			if (!isUniqueViolation(error)) throw error;

			throw new AppError("CONFLICT", "This approval was already used for another key.");
		});

	if (!row) throw new AppError("INTERNAL", "Insert returned no row");

	await writeAudit(tx, ctx, {
		action: "api_key.created",
		departmentId,
		target: { type: "api_key", id: row.id },
		detail: { name, permissions, allowedRanges, days, userId },
	});

	return { ...keyView(row), key };
}

/** Before any transaction, because a refusal is recorded over a connection of its own. */
async function authorizeOwnKeys(ctx: ServiceCtx): Promise<string> {
	const actor = await authorize(ctx, "account.api_keys");
	requireRecentCode(actor);

	return actor.id;
}

/** Locks the person, so that a block and a new key cannot pass each other. */
async function requireNotBlocked(tx: Transaction, userId: string): Promise<void> {
	const [user] = await tx
		.select({ blockedAt: users.apiKeysBlockedAt })
		.from(users)
		.where(eq(users.id, userId))
		.for("update");

	if (!user || user.blockedAt) {
		throw new AppError(
			"FORBIDDEN",
			"An administrator has stopped you from making or replacing API keys.",
		);
	}
}

export async function listOwnKeys(ctx: ServiceCtx) {
	const { id } = requireActor(ctx.actor);

	return keysOf(ctx.db, id);
}

async function keysOf(tx: Transaction, userId: string) {
	const rows = await tx
		.select()
		.from(apiKeys)
		.where(eq(apiKeys.userId, userId))
		.orderBy(asc(apiKeys.createdAt));

	return rows.map(keyView);
}

const working = () => and(isNull(apiKeys.revokedAt), gt(apiKeys.expiresAt, new Date()));

/** `key` is in this answer only. */
export async function createOwnKey(ctx: ServiceCtx, input: unknown) {
	const { departmentId, ...settings } = parseInput(CreateKeyInput, input);

	const userId = await authorizeOwnKeys(ctx);
	requireOwnRights(ctx, settings.permissions, departmentId);

	return ctx.db.transaction(async (tx) => {
		await requireNotBlocked(tx, userId);

		const [own] = await tx
			.select({ keys: count() })
			.from(apiKeys)
			.where(and(eq(apiKeys.userId, userId), working()));

		if ((own?.keys ?? 0) >= MAX_OWN_KEYS) {
			throw new AppError("CONFLICT", `You can have at most ${MAX_OWN_KEYS} keys.`);
		}

		return insertKey(tx, ctx, { userId, serviceAccountId: null, departmentId }, settings);
	});
}

/** Stricter than granting: an administrator's own key works only where they are a member. */
function requireOwnRights(
	ctx: ServiceCtx,
	permissions: readonly Permission[],
	departmentId: string,
) {
	const { access } = requireActor(ctx.actor);

	if (!access.departmentIds.includes(departmentId)) {
		throw new AppError("FORBIDDEN", "You are not in this department.");
	}

	requireAllowed(ctx, permissions, departmentId);
}

type Relation = "own" | "service" | "managed";

/** Why the caller may touch this key. Its holder never changes, so this needs no lock. */
async function relationTo(
	ctx: ServiceCtx,
	keyId: string,
): Promise<{ relation: Relation; found: KeyRow }> {
	const actor = requireActor(ctx.actor);
	const [key] = await ctx.db.select().from(apiKeys).where(eq(apiKeys.id, keyId));

	if (key?.userId && key.userId === actor.id) return { relation: "own", found: key };
	if (!key || (key.userId && !can(actor.access, "api_keys.manage"))) {
		throw new AppError("NOT_FOUND", "There is no such key.");
	}
	if (key.userId) {
		await requireManages(ctx, key.userId);

		return { relation: "managed", found: key };
	}

	await authorize(ctx, "department.service_accounts", key.departmentId);

	return { relation: "service", found: key };
}

async function requireManages(ctx: ServiceCtx, userId: string): Promise<void> {
	const actor = await authorize(ctx, "api_keys.manage");

	if (!canActOn(actor.access, await loadAccess(ctx.db, userId))) {
		throw new AppError("FORBIDDEN", "You can only change people below your highest role.");
	}
}

async function lockKey(tx: Transaction, keyId: string): Promise<KeyRow> {
	const [key] = await tx.select().from(apiKeys).where(eq(apiKeys.id, keyId)).for("update");

	if (!key) throw new AppError("NOT_FOUND", "There is no such key.");

	return key;
}

function requireWorking({ revokedAt, expiresAt }: KeyRow): void {
	if (revokedAt || expiresAt <= new Date()) {
		throw new AppError("CONFLICT", "This key was revoked or has expired.");
	}
}

type KeyChanges = Omit<typeof UpdateKeyInput.infer, "keyId">;

const added = (key: KeyRow, { permissions = [] }: KeyChanges): Permission[] =>
	permissions.filter((permission) => !key.permissions.includes(permission));

const opensUp = (key: KeyRow, { allowedRanges }: KeyChanges): boolean =>
	allowedRanges !== undefined && !rangesInside(allowedRanges, key.allowedRanges);

export async function updateKey(ctx: ServiceCtx, input: unknown) {
	const { keyId, ...changes } = parseInput(UpdateKeyInput, input);
	const { relation, found } = await relationTo(ctx, keyId);
	const isWider = added(found, changes).length > 0 || opensUp(found, changes);
	// Widening a key is as good as making a new one.
	const ownerId = isWider && relation === "own" ? await authorizeOwnKeys(ctx) : undefined;
	if (isWider && relation === "service") requireRecentCode(requireActor(ctx.actor));

	return ctx.db.transaction(async (tx) => {
		if (ownerId) await requireNotBlocked(tx, ownerId);

		const key = await lockKey(tx, keyId);
		requireWorking(key);

		const more = added(key, changes);

		if (relation === "managed" && (more.length > 0 || opensUp(key, changes))) {
			throw new AppError(
				"FORBIDDEN",
				"You can only take permissions and addresses from another person's key.",
			);
		}

		if (more.length > 0) requireAllowed(ctx, more, key.departmentId);

		const [after] = await tx
			.update(apiKeys)
			.set({
				name: changes.name ?? key.name,
				permissions: changes.permissions ?? key.permissions,
				allowedRanges: changes.allowedRanges ?? key.allowedRanges,
			})
			.where(eq(apiKeys.id, keyId))
			.returning();

		if (!after) throw new AppError("INTERNAL", "Update returned no row");

		const { name, permissions, allowedRanges } = key;
		await writeAudit(tx, ctx, {
			action: "api_key.changed",
			departmentId: key.departmentId,
			target: { type: "api_key", id: keyId },
			detail: { from: { name, permissions, allowedRanges }, to: changes, userId: key.userId },
		});

		return keyView(after);
	});
}

/**
 * A new secret with the same settings; the old one stops at once. Never for somebody
 * else's key: whoever sees the new secret could act as that person.
 */
export async function regenerateKey(ctx: ServiceCtx, input: unknown) {
	const { keyId, days } = parseInput(RegenerateKeyInput, input);
	const { relation, found } = await relationTo(ctx, keyId);

	if (relation === "managed") {
		throw new AppError("FORBIDDEN", "Only its owner can replace this key. You can revoke it.");
	}

	const ownerId = relation === "own" ? await authorizeOwnKeys(ctx) : undefined;
	const { waiting, approvalId } = await serviceKeyApproval(ctx, found);
	if (waiting) return waiting;

	const next = await ctx.db.transaction(async (tx) => {
		// The person before the key, in the same order as blockKeys.
		if (ownerId) await requireNotBlocked(tx, ownerId);

		const key = await lockKey(tx, keyId);
		if (key.revokedAt) throw new AppError("CONFLICT", "This key was revoked. Make a new one.");

		if (ownerId) requireOwnRights(ctx, key.permissions, key.departmentId);
		else requireAllowed(ctx, key.permissions, key.departmentId);

		await tx.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, keyId));
		await writeAudit(tx, ctx, {
			action: "api_key.replaced",
			departmentId: key.departmentId,
			target: { type: "api_key", id: keyId },
		});

		const { name, permissions, allowedRanges } = key;

		return insertKey(tx, ctx, { ...key, approvalId }, {
			name,
			permissions,
			allowedRanges,
			days,
		} as Settings);
	});
	if (found.serviceAccountId) await tellLeads(ctx, found.departmentId, next.name);

	return next;
}

/** Stops working at once. The row stays, so that the audit trail still has its name. */
export async function revokeKey(ctx: ServiceCtx, input: unknown): Promise<void> {
	const { keyId } = parseInput(KeyInput, input);

	await relationTo(ctx, keyId);
	await ctx.db.transaction(async (tx) => {
		const key = await lockKey(tx, keyId);

		if (key.revokedAt) return;

		await tx.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, keyId));
		await writeAudit(tx, ctx, {
			action: "api_key.revoked",
			departmentId: key.departmentId,
			target: { type: "api_key", id: keyId },
			detail: { name: key.name, userId: key.userId },
		});
	});
}

export async function listPersonKeys(ctx: ServiceCtx, input: unknown) {
	const { userId } = parseInput(PersonKeysInput, input);

	await authorize(ctx, "api_keys.manage");

	const access = await loadAccess(ctx.db, userId);
	const [user] = await ctx.db
		.select({ blockedAt: users.apiKeysBlockedAt })
		.from(users)
		.where(eq(users.id, userId));

	if (!user) throw new AppError("NOT_FOUND", "There is no such person.");

	return {
		allowedByRoles: can(access, "account.api_keys"),
		blocked: user.blockedAt !== null,
		keys: await keysOf(ctx.db, userId),
	};
}

/** Stops a person from making or replacing keys, or lets them again. */
export async function blockKeys(ctx: ServiceCtx, input: unknown): Promise<void> {
	const { userId, blocked, revokeExisting, reason } = parseInput(BlockKeysInput, input);

	await requireManages(ctx, userId);
	await ctx.db.transaction(async (tx) => {
		const [user] = await tx.select().from(users).where(eq(users.id, userId)).for("update");

		if (!user) throw new AppError("NOT_FOUND", "There is no such person.");

		await tx
			.update(users)
			.set({ apiKeysBlockedAt: blocked ? new Date() : null, updatedAt: new Date() })
			.where(eq(users.id, userId));

		const revoked = revokeExisting
			? await tx
					.update(apiKeys)
					.set({ revokedAt: new Date() })
					.where(and(eq(apiKeys.userId, userId), isNull(apiKeys.revokedAt)))
					.returning({ id: apiKeys.id })
			: [];

		await writeAudit(tx, ctx, {
			action: blocked ? "person.api_keys_blocked" : "person.api_keys_allowed",
			target: { type: "user", id: userId },
			detail: { reason, keysRevoked: revoked.length },
		});
	});
}
