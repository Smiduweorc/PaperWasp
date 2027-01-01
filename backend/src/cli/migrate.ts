import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { env } from "../config/env";
import { LOCKS } from "../lib/locks";
import { logger } from "../lib/logger";

/**
 * Applies the migrations that are missing. drizzle-kit does the same, but it is a
 * development tool and not in the image. DATABASE_URL must be the owner's.
 */
const client = new Client({ connectionString: env.DATABASE_URL });

await client.connect();
try {
	// Two at once would run the same migration twice. Ends with the connection.
	await client.query("select pg_advisory_lock($1)", [LOCKS.migrate]);
	await migrate(drizzle(client), { migrationsFolder: `${import.meta.dir}/../../drizzle` });
	logger.info({ event: "migrations.done" }, "database is up to date");
} finally {
	await client.end();
}
