import { readFile } from "node:fs/promises";
import { Client, escapeIdentifier, escapeLiteral } from "pg";
import { env } from "../config/env";
import { logger } from "../lib/logger";

/**
 * Applies deploy/sql/roles.sql, and lets a role sign in when its password is given as
 * DB_PASSWORD_API, DB_PASSWORD_ADMIN and so on. DATABASE_URL must be the owner's.
 */
const NAMES = ["api", "admin", "gateway", "dispatcher", "notifier", "sealer"];
const file = process.env.ROLES_FILE ?? `${import.meta.dir}/../../../deploy/sql/roles.sql`;
const client = new Client({ connectionString: env.DATABASE_URL });

await client.connect();
try {
	await client.query("begin");
	// Its locks would hold up everybody behind one long query. Better to fail and be started again.
	await client.query("set local lock_timeout = '10s'");
	await client.query(await readFile(file, "utf8"));

	for (const name of NAMES) {
		const password = process.env[`DB_PASSWORD_${name.toUpperCase()}`];
		if (!password) continue;

		const role = escapeIdentifier(`paperwasp_${name}`);
		await client.query(`alter role ${role} login password ${escapeLiteral(password)}`);
		logger.info({ role: `paperwasp_${name}` }, "database role can sign in");
	}

	await client.query("commit");
} finally {
	await client.end();
}
