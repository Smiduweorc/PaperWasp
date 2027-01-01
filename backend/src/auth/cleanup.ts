import { sql } from "drizzle-orm";
import type { Database } from "../db";
import { deleteWhere } from "../lib/deleteWhere";
import { DAY_MS } from "./codes";

/** Deletes what can no longer be used. Refresh tokens go with their session. */
export async function deleteExpired(db: Database, now = new Date()) {
	const at = now.toISOString();
	const dayAgo = new Date(now.getTime() - DAY_MS).toISOString();

	return {
		revokedTokens: await deleteWhere(db, "revoked_tokens", sql`expires_at <= ${at}`),
		sessions: await deleteWhere(db, "sessions", sql`expires_at <= ${at}`),
		// Kept for a day after use, because they count towards the limits on guessing.
		codeChallenges: await deleteWhere(db, "code_challenges", sql`created_at <= ${dayAgo}`),
	};
}
