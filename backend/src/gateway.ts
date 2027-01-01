import { env } from "./config/env";
import { storageConfig } from "./config/storage";
import { createDatabase } from "./db";
import { createGateway } from "./gateway/app";
import { logger } from "./lib/logger";
import { count, serveMetrics } from "./lib/metrics";
import { connectBroker } from "./lib/queue";
import { s3Storage } from "./lib/storage";

/** The only door workers have to the database. It serves no people. */
const { db, pool } = createDatabase(env.DATABASE_URL, logger);
// Shown as 0 from the start, or an alert would miss the first one.
count("paperwasp_infected_files_total", {}, 0);
const broker = await connectBroker(env.AMQP_URL, logger);

const app = createGateway({
	db,
	log: logger,
	storage: s3Storage(storageConfig),
	announce(jobId) {
		broker.announce(jobId).catch((err: unknown) => {
			// Streams poll as well, so this only makes them slower.
			logger.debug({ event: "announce.failed", err }, "progress not announced");
		});
	},
});

app.listen(env.GATEWAY_PORT, ({ port }) => logger.info({ port }, "worker gateway listening"));
serveMetrics(pool, logger);

let stopping = false;

async function stop(): Promise<void> {
	if (stopping) return;
	stopping = true;
	await app.stop();
	await broker.close();
	await pool.end();
	process.exit(0);
}

for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void stop());
