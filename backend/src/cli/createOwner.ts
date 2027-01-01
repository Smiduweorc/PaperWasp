import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { eq } from "drizzle-orm";
import { env } from "../config/env";
import { createDatabase } from "../db";
import { roles, userRoles, users } from "../db/schema";
import { logger } from "../lib/logger";
import { writeAudit } from "../services/audit.service";

/**
 * bun run create-owner --email ada@example.com --name "Ada"
 *
 * The Owner role can only be given here, by somebody with access to the server.
 */
const { values } = parseArgs({
	options: { email: { type: "string" }, name: { type: "string" } },
});

if (!values.email?.includes("@") || !values.name) {
	logger.error('Usage: bun run create-owner --email ada@example.com --name "Ada"');
	process.exit(1);
}

const email = values.email.toLowerCase();
const { name } = values;
const { db, pool } = createDatabase(env.DATABASE_URL, logger);

await db.transaction(async (tx) => {
	const [owner] = await tx.select().from(roles).where(eq(roles.name, "Owner"));

	if (!owner) throw new Error("The Owner role is missing. Run the migrations first.");

	const [user] = await tx
		.insert(users)
		.values({ email, name })
		.onConflictDoUpdate({ target: users.email, set: { disabledAt: null } })
		.returning({ id: users.id });

	if (!user) throw new Error("Insert returned no row");

	await tx.insert(userRoles).values({ userId: user.id, roleId: owner.id }).onConflictDoNothing();
	await writeAudit(
		tx,
		{ actor: null, requestId: `cli-${randomUUID()}` },
		{ action: "person.made_owner", target: { type: "user", id: user.id }, detail: { email } },
	);
});

logger.info("Owner ready. Sign in with an email code, then set up an authenticator.");
await pool.end();
