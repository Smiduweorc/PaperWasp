import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { Database } from "../db";
import * as schema from "../db/schema";

const MIGRATIONS_FOLDER = new URL("../../drizzle", import.meta.url).pathname;

const open: PGlite[] = [];

/**
 * Called after every test by src/test/setup.ts. Each PGlite holds a whole Postgres in memory until
 * it is closed.
 */
export async function closeTestDatabases(): Promise<void> {
	await Promise.all(open.splice(0).map((client) => client.close()));
}

/**
 * PGlite, a Postgres in this process, with the migrations from `drizzle/`. The cast is needed
 * because the Drizzle types of PGlite and node-postgres differ.
 */
export async function createTestDatabase(): Promise<Database> {
	const client = new PGlite();
	open.push(client);
	const db = drizzle(client, { schema });

	await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });

	return db as unknown as Database;
}
