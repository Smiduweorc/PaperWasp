import { setTimeout as sleep } from "node:timers/promises";
import { sql } from "drizzle-orm";
import { sealerFrom } from "./audit/config";
import { sealNext, unsealedSeconds } from "./audit/sealing";
import { env } from "./config/env";
import { createDatabase } from "./db";
import { logger } from "./lib/logger";
import { count, gauge, serveMetrics } from "./lib/metrics";
import { effectiveSettings } from "./settings/settings";

/** Seals new audit events into the archive. A second copy waits until the first one stops. */

const SEAL_EVERY_MS = 10_000;
/** After an outage, so that a signal to stop is still noticed in between. */
const SEALS_PER_ROUND = 100;
const LATE_SECONDS = 15 * 60;

const { archive, signer, keys } = sealerFrom(env);
const { db, pool } = createDatabase(env.DATABASE_URL, logger, 5);
const stop = new AbortController();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.on(signal, () => stop.abort());
}

async function sealAll(): Promise<void> {
	for (let round = 0; round < SEALS_PER_ROUND && !stop.signal.aborted; round++) {
		const seal = await sealNext({ db, archive, signer, keys });

		if (!seal) return;

		count("paperwasp_audit_seals_total");
		logger.info({ event: "audit.sealed", number: seal.number }, "audit events sealed");
	}
}

/** Removes events from the database that the archive has held for long enough. */
async function expireSealed(): Promise<void> {
	const { auditOnlineDays } = await effectiveSettings(db, null);

	for (let count = 0; count < SEALS_PER_ROUND && !stop.signal.aborted; count++) {
		const { rows } = await db.execute<{ expired: boolean }>(
			sql`select expire_audit_seal(${auditOnlineDays}::int) as expired`,
		);

		if (!rows[0]?.expired) return;
	}
}

gauge("paperwasp_audit_unsealed_seconds", async () => [[{}, await unsealedSeconds(db)]]);
serveMetrics(pool, logger);
await archive.prepare();
logger.info(
	{ keyId: signer.keyId, publicKey: signer.publicKey },
	"sealing audit events; keep this public key",
);

while (!stop.signal.aborted) {
	try {
		await sealAll();
		await expireSealed();
	} catch (err) {
		// The events stay where they are; the next round tries again.
		logger.error({ event: "audit.seal_failed", err }, "audit events not sealed");
	}

	try {
		const seconds = Math.round(await unsealedSeconds(db));

		if (seconds > LATE_SECONDS) {
			logger.error({ event: "audit.seal_late", seconds }, "audit events wait too long");
		}
	} catch (err) {
		logger.error({ event: "audit.check_failed", err }, "cannot tell what is unsealed");
	}

	await sleep(SEAL_EVERY_MS, undefined, { signal: stop.signal }).catch(() => {});
}

await pool.end();
