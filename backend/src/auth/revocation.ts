import { and, gt, inArray } from "drizzle-orm";
import type { RevocationStore } from "lacewing";
import type { Database } from "../db";
import { revokedTokens } from "../db/schema";
import { sha256 } from "../lib/secrets";
import { ACCESS_TOKEN_LEEWAY_SECONDS, ACCESS_TOKEN_SECONDS } from "./lifetimes";

export type Transaction = Pick<
	Database,
	"select" | "insert" | "update" | "delete" | "execute" | "transaction"
>;

const tokenKey = (jti: string) => sha256(`jti:${jti}`);
const sessionKey = (sid: string) => sha256(`sid:${sid}`);

/** The verifier accepts a token for a few seconds after its expiry, so rows stay as long. */
const withLeeway = (expiry: Date) =>
	new Date(expiry.getTime() + ACCESS_TOKEN_LEEWAY_SECONDS * 1000);

/**
 * lacewing calls this for every token whose signature and claims are good, and refuses the
 * token when it throws. In PostgreSQL rather than lacewing's MemoryRevocationStore, because
 * every copy of the API has to refuse the same tokens, also after a restart.
 */
export function revocationStore(db: Database): RevocationStore {
	return {
		async isRevoked({ jti, sid }) {
			// Every token we sign has both. One without them is not ours to vouch for.
			if (!jti || !sid) return true;

			const [row] = await db
				.select({ idHash: revokedTokens.idHash })
				.from(revokedTokens)
				.where(
					and(
						inArray(revokedTokens.idHash, [tokenKey(jti), sessionKey(sid)]),
						gt(revokedTokens.expiresAt, new Date()),
					),
				)
				.limit(1);

			return row !== undefined;
		},
	};
}

/** Refuses one access token until it would have expired. */
export async function revokeToken(tx: Transaction, jti: string, expiry: Date): Promise<void> {
	await tx
		.insert(revokedTokens)
		.values({ idHash: tokenKey(jti), expiresAt: withLeeway(expiry) })
		.onConflictDoNothing();
}

/** Refuses every access token of these sessions. None can be newer than now. */
export async function revokeSessionTokens(tx: Transaction, sessionIds: string[]): Promise<void> {
	if (sessionIds.length === 0) return;

	const expiresAt = withLeeway(new Date(Date.now() + ACCESS_TOKEN_SECONDS * 1000));

	await tx
		.insert(revokedTokens)
		.values(sessionIds.map((sid) => ({ idHash: sessionKey(sid), expiresAt })))
		.onConflictDoNothing();
}
