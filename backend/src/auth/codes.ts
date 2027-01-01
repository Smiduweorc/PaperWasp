import { randomUUID } from "node:crypto";
import { and, count, eq, gt, isNull, lt, sql, sum } from "drizzle-orm";
import { TOTP } from "otpauth";
import type { Surface } from "../config/surface";
import type { Database } from "../db";
import { authenticators, codeChallenges, recoveryCodes } from "../db/schema";
import { decrypt, emailCode, encrypt, hashCode, hashesMatch, recoveryCode } from "../lib/secrets";
import type { ServiceCtx } from "../services/context";
import { CODE_LIFETIME_MS } from "./lifetimes";
import type { Transaction } from "./revocation";

export type CodeMethod = "email" | "authenticator";
type Challenge = typeof codeChallenges.$inferSelect;

const WRONG_TRIES = 5;
const CHALLENGES_PER_WINDOW = 5;
const WINDOW_MS = 15 * 60_000;
/** After this many wrong app codes in a day only email codes work, which are longer. */
const WRONG_APP_CODES_PER_DAY = 20;
export const DAY_MS = 24 * 60 * 60_000;
const RECOVERY_CODES = 10;

const totp = (secret?: string) =>
	new TOTP({ issuer: "PaperWasp", ...(secret && { secret }), digits: 6, period: 30 });

interface NewChallenge {
	purpose: Challenge["purpose"];
	method: CodeMethod;
	/** Null when nobody has the address: the same work is done, and no code will match. */
	userId: string | null;
	email: string;
	surface: Surface;
}

/**
 * Starts an attempt. `code` is what to email, and is absent when there is nothing to send:
 * for an app code, an unknown address, or too many attempts in a short time.
 */
export async function startChallenge(
	db: Database,
	{ purpose, method, userId, email, surface }: NewChallenge,
): Promise<{ challengeId: string; code?: string }> {
	const [recent] = await db
		.select({ started: count() })
		.from(codeChallenges)
		.where(
			and(
				eq(codeChallenges.email, email),
				gt(codeChallenges.createdAt, new Date(Date.now() - WINDOW_MS)),
			),
		);
	const challengeId = randomUUID();

	if ((recent?.started ?? 0) >= CHALLENGES_PER_WINDOW) return { challengeId };

	const code = method === "email" ? emailCode() : undefined;

	await db.insert(codeChallenges).values({
		id: challengeId,
		purpose,
		userId,
		email,
		surface,
		codeHash: code ? hashCode(challengeId, code) : null,
		expiresAt: new Date(Date.now() + CODE_LIFETIME_MS),
	});

	return { challengeId, ...(code && userId && { code }) };
}

/** Marks the code's time step as used in the same statement, so it cannot work twice. */
async function acceptAppCode(tx: Transaction, userId: string, code: string): Promise<boolean> {
	const [row] = await tx.select().from(authenticators).where(eq(authenticators.userId, userId));

	if (!row) return false;

	const app = totp(decrypt(row.encryptedSecret, userId));
	const offset = app.validate({ token: code, window: 1 });

	if (offset === null) return false;

	const step = app.counter() + offset;
	const used = await tx
		.update(authenticators)
		.set({ lastStep: step })
		.where(and(eq(authenticators.userId, userId), lt(authenticators.lastStep, step)))
		.returning({ userId: authenticators.userId });

	return used.length > 0;
}

async function acceptRecoveryCode(db: Database, userId: string, code: string): Promise<boolean> {
	const used = await db
		.delete(recoveryCodes)
		.where(
			and(
				eq(recoveryCodes.userId, userId),
				eq(recoveryCodes.codeHash, hashCode(userId, code.toLowerCase())),
			),
		)
		.returning({ userId: recoveryCodes.userId });

	return used.length > 0;
}

async function appCodesBlocked(db: Database, email: string): Promise<boolean> {
	const [row] = await db
		.select({ wrong: sum(codeChallenges.wrongTries).mapWith(Number) })
		.from(codeChallenges)
		.where(
			and(
				eq(codeChallenges.email, email),
				isNull(codeChallenges.codeHash),
				gt(codeChallenges.createdAt, new Date(Date.now() - DAY_MS)),
			),
		);

	return (row?.wrong ?? 0) > WRONG_APP_CODES_PER_DAY;
}

async function codeIsRight(db: Database, challenge: Challenge, code: string): Promise<boolean> {
	if (challenge.codeHash) {
		return hashesMatch(challenge.codeHash, hashCode(challenge.id, code));
	}

	if (!challenge.userId) return false;
	if (code.length > 8) return acceptRecoveryCode(db, challenge.userId, code);
	if (await appCodesBlocked(db, challenge.email)) return false;

	const [confirmed] = await db
		.select({ at: authenticators.confirmedAt })
		.from(authenticators)
		.where(eq(authenticators.userId, challenge.userId));

	return confirmed?.at ? acceptAppCode(db, challenge.userId, code) : false;
}

/**
 * Returns the attempt when the code is right. The try is
 * counted before the code is looked at, so parallel guesses do not get extra ones.
 */
export async function finishChallenge(
	{ db, surface }: Pick<ServiceCtx, "db" | "surface">,
	purpose: Challenge["purpose"],
	challengeId: string,
	typedCode: string,
): Promise<{ userId: string; email: string; method: CodeMethod } | "wrong" | "unknown"> {
	const code = typedCode.replace(/\s/g, "");

	const [challenge] = await db
		.update(codeChallenges)
		.set({ wrongTries: sql`${codeChallenges.wrongTries} + 1` })
		.where(
			and(
				eq(codeChallenges.id, challengeId),
				eq(codeChallenges.purpose, purpose),
				eq(codeChallenges.surface, surface),
				lt(codeChallenges.wrongTries, WRONG_TRIES),
				gt(codeChallenges.expiresAt, new Date()),
			),
		)
		.returning();

	if (!challenge) return "unknown";
	// Nobody has this address, so there is no account to warn about.
	if (!challenge.userId) return "unknown";
	if (!(await codeIsRight(db, challenge, code))) return "wrong";

	const [won] = await db
		.delete(codeChallenges)
		.where(eq(codeChallenges.id, challengeId))
		.returning();

	if (!won?.userId) return "wrong";

	return {
		userId: won.userId,
		email: won.email,
		method: won.codeHash ? "email" : "authenticator",
	};
}

/** Stores an unconfirmed secret and returns it. This is the only time it is shown. */
export async function createAuthenticator(
	tx: Transaction,
	userId: string,
	email: string,
): Promise<{ secret: string; uri: string }> {
	const app = totp();
	const encryptedSecret = encrypt(app.secret.base32, userId);

	await tx
		.insert(authenticators)
		.values({ userId, encryptedSecret })
		.onConflictDoUpdate({
			target: authenticators.userId,
			set: { encryptedSecret, lastStep: 0 },
			setWhere: isNull(authenticators.confirmedAt),
		});

	app.label = email;

	return { secret: app.secret.base32, uri: app.toString() };
}

export async function confirmAuthenticator(
	tx: Transaction,
	userId: string,
	code: string,
): Promise<boolean> {
	if (!(await acceptAppCode(tx, userId, code.replace(/\s/g, "")))) return false;

	const confirmed = await tx
		.update(authenticators)
		.set({ confirmedAt: new Date() })
		.where(and(eq(authenticators.userId, userId), isNull(authenticators.confirmedAt)))
		.returning({ userId: authenticators.userId });

	return confirmed.length > 0;
}

export async function removeAuthenticator(tx: Transaction, userId: string): Promise<boolean> {
	await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
	const removed = await tx
		.delete(authenticators)
		.where(eq(authenticators.userId, userId))
		.returning({ userId: authenticators.userId });

	return removed.length > 0;
}

/** Replaces the old set. The codes are returned once and only their hashes are kept. */
export async function replaceRecoveryCodes(tx: Transaction, userId: string): Promise<string[]> {
	const codes = Array.from({ length: RECOVERY_CODES }, recoveryCode);

	await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
	await tx
		.insert(recoveryCodes)
		.values(codes.map((code) => ({ userId, codeHash: hashCode(userId, code) })));

	return codes;
}
