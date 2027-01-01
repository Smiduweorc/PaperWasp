import { and, eq, gt, isNotNull, not, sql } from "drizzle-orm";
import type { Transaction } from "../auth/revocation";
import { files } from "../db/schema";
import type { Settings } from "../models/settings";

const COUNT_LIMIT = 100_000;

/**
 * Files that are older than these settings allow, although their own expiry date is later.
 * An input counts from the end of the last job that used it, a result from its creation.
 */
export function outlived(settings: Settings) {
	const inputCutoff = sql`now() - make_interval(hours => ${settings.inputKeepHours}::int)`;
	const resultCutoff = sql`now() - make_interval(hours => ${settings.resultKeepHoursMax}::int)`;

	return sql`(
		${files.kind} = 'result' and ${files.createdAt} < ${resultCutoff}
		or ${files.kind} = 'input' and ${files.createdAt} < ${inputCutoff} and not exists (
			select 1 from tasks t join jobs j on j.id = t.job_id
			where t.input_file_id = ${files.id}
				and (j.finished_at is null or j.finished_at >= ${inputCutoff})
		)
	)`;
}

/** How many ready files only the new settings would delete. Stops at 100,000. */
export async function countOutlived(
	tx: Transaction,
	departmentId: string,
	{ before, after }: { before: Settings; after: Settings },
): Promise<number> {
	const found = tx
		.select({ id: files.id })
		.from(files)
		.where(
			and(
				eq(files.departmentId, departmentId),
				eq(files.status, "ready"),
				// Without a date, a job still needs the file.
				isNotNull(files.expiresAt),
				gt(files.expiresAt, sql`now()`),
				outlived(after),
				not(outlived(before)),
			),
		)
		.limit(COUNT_LIMIT)
		.as("found");
	const [row] = await tx.select({ count: sql<number>`count(*)::int` }).from(found);

	return row?.count ?? 0;
}
