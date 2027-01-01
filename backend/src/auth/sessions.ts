import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import type { Surface } from "../config/surface";
import type { Database } from "../db";
import { refreshTokens, sessions, users } from "../db/schema";
import { AppError } from "../lib/errors";
import { randomToken, sha256 } from "../lib/secrets";
import { writeAudit } from "../services/audit.service";
import type { ServiceCtx } from "../services/context";
import { signAccessToken } from "./jwt";
import { ACCESS_TOKEN_SECONDS, REFRESH_OVERLAP_MS, SESSION_SECONDS } from "./lifetimes";
import { revokeSessionTokens, revokeToken, type Transaction } from "./revocation";

/** These functions check no permission. The calling service has done so. */

export interface IssuedSession {
	userId: string;
	sessionId: string;
	accessToken: string;
	refreshToken: string;
	expiresAt: Date;
}

export interface Proof {
	emailCodeAt: Date | null;
	authenticatorAt: Date | null;
}

const newAccessWindow = () => ({
	accessTokenId: randomUUID(),
	accessExpiresAt: new Date(Date.now() + ACCESS_TOKEN_SECONDS * 1000),
});

export async function startSession(
	tx: Transaction,
	userId: string,
	proof: Proof,
	{ userAgent, surface }: Pick<ServiceCtx, "userAgent" | "surface">,
): Promise<IssuedSession> {
	const access = newAccessWindow();
	const refreshToken = randomToken();
	const expiresAt = new Date(Date.now() + SESSION_SECONDS * 1000);

	const [session] = await tx
		.insert(sessions)
		.values({
			userId,
			surface,
			userAgent: userAgent?.slice(0, 300),
			...proof,
			...access,
			expiresAt,
		})
		.returning({ id: sessions.id });

	if (!session) throw new AppError("INTERNAL", "Insert returned no row");

	await tx
		.insert(refreshTokens)
		.values({ tokenHash: sha256(refreshToken), sessionId: session.id });

	const accessToken = await signAccessToken(
		{ userId, sessionId: session.id },
		access.accessTokenId,
	);

	return { userId, sessionId: session.id, accessToken, refreshToken, expiresAt };
}

/**
 * Ends sessions and refuses their access tokens at once. Returns how many ended.
 * `only` ends that one; `except` spares one.
 */
export async function endSessions(
	tx: Transaction,
	userId: string,
	{ only, except }: { only?: string; except?: string } = {},
): Promise<number> {
	const ended = await tx
		.update(sessions)
		.set({ endedAt: new Date() })
		.where(
			and(
				eq(sessions.userId, userId),
				isNull(sessions.endedAt),
				only ? eq(sessions.id, only) : undefined,
				except ? ne(sessions.id, except) : undefined,
			),
		)
		.returning({ id: sessions.id });

	const ids = ended.map((session) => session.id);

	await revokeSessionTokens(tx, ids);

	if (ids.length > 0) {
		await tx.delete(refreshTokens).where(inArray(refreshTokens.sessionId, ids));
	}

	return ids.length;
}

const expired = () => new AppError("UNAUTHORIZED", "Your session has ended. Sign in again.");

type Rotation =
	| { kind: "issued"; session: IssuedSession }
	| { kind: "overlap" }
	| { kind: "reused"; userId: string; sessionId: string }
	| { kind: "invalid" };

/** Locks the session row, so a refresh and an "end session" cannot pass each other. */
async function rotate(tx: Transaction, refreshToken: string, surface: Surface): Promise<Rotation> {
	const tokenHash = sha256(refreshToken);

	const [found] = await tx
		.select({ session: sessions })
		.from(sessions)
		.innerJoin(refreshTokens, eq(refreshTokens.sessionId, sessions.id))
		.innerJoin(users, eq(users.id, sessions.userId))
		.where(
			and(
				eq(refreshTokens.tokenHash, tokenHash),
				eq(sessions.surface, surface),
				isNull(sessions.endedAt),
				isNull(users.disabledAt),
			),
		)
		.for("update", { of: sessions });

	if (!found || found.session.expiresAt.getTime() <= Date.now()) return { kind: "invalid" };

	const { session } = found;
	// Read after the lock: the other tab may have used the token while this one waited.
	const [token] = await tx
		.select({ usedAt: refreshTokens.usedAt })
		.from(refreshTokens)
		.where(eq(refreshTokens.tokenHash, tokenHash));

	if (!token) return { kind: "invalid" };

	if (token.usedAt) {
		const overlaps = Date.now() - token.usedAt.getTime() < REFRESH_OVERLAP_MS;

		return overlaps
			? { kind: "overlap" }
			: { kind: "reused", userId: session.userId, sessionId: session.id };
	}

	const access = newAccessWindow();
	const next = randomToken();

	await revokeToken(tx, session.accessTokenId, session.accessExpiresAt);
	await tx
		.update(refreshTokens)
		.set({ usedAt: new Date() })
		.where(eq(refreshTokens.tokenHash, tokenHash));
	await tx.insert(refreshTokens).values({ tokenHash: sha256(next), sessionId: session.id });
	await tx
		.update(sessions)
		.set({ ...access, lastUsedAt: new Date() })
		.where(eq(sessions.id, session.id));

	const identity = { userId: session.userId, sessionId: session.id };

	return {
		kind: "issued",
		session: {
			...identity,
			accessToken: await signAccessToken(identity, access.accessTokenId),
			refreshToken: next,
			expiresAt: session.expiresAt,
		},
	};
}

/** Trades a refresh token for new tokens. Each one works once. */
export async function refreshSession(
	ctx: ServiceCtx & { db: Database },
	refreshToken: string | undefined,
): Promise<IssuedSession> {
	if (!refreshToken) throw expired();

	const result = await ctx.db.transaction((tx) => rotate(tx, refreshToken, ctx.surface));

	if (result.kind === "issued") return result.session;

	if (result.kind === "overlap") {
		// Another tab was first, and its cookies are already in the browser.
		throw new AppError("CONFLICT", "The session was refreshed a moment ago. Try again.");
	}

	if (result.kind === "reused") {
		const { userId, sessionId } = result;

		// Its own transaction: it has to stay although this request fails.
		await ctx.db.transaction(async (tx) => {
			await endSessions(tx, userId, { only: sessionId });
			await writeAudit(tx, ctx, {
				action: "session.refresh_token_reused",
				result: "refused",
				actorId: userId,
				sessionId,
			});
		});
		ctx.log.warn({ event: "session.refresh_token_reused", userId, sessionId }, "session ended");
	}

	throw expired();
}
