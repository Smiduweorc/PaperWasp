import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../db";

const BATCH = 1_000;
const ROWS_PER_RUN = 50_000;

/** Small batches, so the deletes never hold many rows; skip locked, so two copies can run. */
export async function deleteWhere(
	db: Database,
	table: string,
	condition: SQL,
	batch = BATCH,
): Promise<number> {
	const name = sql.identifier(table);
	let deleted = 0;

	while (deleted < ROWS_PER_RUN) {
		const { rowCount, affectedRows } = (await db.execute(
			sql`delete from ${name} where ctid = any(array(
				select ctid from ${name} where ${condition} limit ${batch} for update skip locked))`,
		)) as { rowCount?: number | null; affectedRows?: number };
		// PGlite, used in the tests, has its own name for it.
		const inBatch = rowCount ?? affectedRows ?? 0;

		deleted += inBatch;

		if (inBatch < batch) break;
	}

	return deleted;
}
