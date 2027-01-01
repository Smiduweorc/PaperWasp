import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { asc } from "drizzle-orm";
import { archiveFrom } from "../audit/config";
import { sealName } from "../audit/seal";
import { env } from "../config/env";
import { createDatabase } from "../db";
import { auditSeals } from "../db/schema";
import { logger } from "../lib/logger";
import { writeAudit } from "../services/audit.service";

/**
 * bun run src/cli/continueAudit.ts --from paperwasp-audit
 *
 * After the database was restored from a backup. The archive then holds seals that the
 * database lacks, and nobody can replace them. This copies the seals that both know to the
 * new bucket in AUDIT_BUCKET, where the chain goes on. The old bucket stays as it is.
 */
const { values } = parseArgs({ options: { from: { type: "string" } } });
const target = archiveFrom(env);

if (!values.from || !target || values.from === env.AUDIT_BUCKET) {
	throw new Error("Give --from <old bucket>, and a new bucket in AUDIT_BUCKET");
}

const source = archiveFrom({ ...env, AUDIT_BUCKET: values.from });
const { db, pool } = createDatabase(env.DATABASE_URL, logger);
const seals = await db
	.select({ number: auditSeals.number })
	.from(auditSeals)
	.orderBy(asc(auditSeals.number));

await target.prepare();
for (const { number } of seals) {
	const name = sealName(number);
	const file = await source?.get(name);

	if (!file) throw new Error(`${values.from} has no ${name}`);

	const isNew = await target.put(name, file.text);

	if (!isNew && (await target.get(name))?.text !== file.text) {
		throw new Error(`${env.AUDIT_BUCKET} has another ${name}. Choose an empty bucket`);
	}
}

await writeAudit(
	db,
	{ actor: null, requestId: `cli-${randomUUID()}` },
	{
		action: "audit.archive_continued",
		detail: { from: values.from, to: env.AUDIT_BUCKET, seals: seals.length },
	},
);
logger.info({ seals: seals.length }, "the audit chain can go on in the new bucket");
await pool.end();
// The storage client's idle connections would keep the process for another minute.
process.exit(0);
