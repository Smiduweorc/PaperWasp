import { createApp } from "./app";
import { checkTokenConfig } from "./auth/jwt";
import { env } from "./config/env";
import { storageConfig } from "./config/storage";
import { createDatabase } from "./db";
import { ProgressHub } from "./http/progress";
import { logger } from "./lib/logger";
import { smtpMailer } from "./lib/mailer";
import { serveMetrics } from "./lib/metrics";
import { type Broker, connectBroker } from "./lib/queue";
import { s3Storage } from "./lib/storage";

const BROKER_RETRY_MS = 10_000;

await checkTokenConfig();

const { db, pool, scoped } = createDatabase(env.DATABASE_URL, logger);
const mailer = smtpMailer(env.SMTP_URL, env.MAIL_FROM);
const storage = s3Storage(storageConfig);

const progress = new ProgressHub();
let broker: Broker | undefined;

/** Until this succeeds, live streams poll the database, so a start needs no RabbitMQ. */
async function listenForProgress(): Promise<void> {
	let connected: Broker | undefined;

	try {
		connected = await connectBroker(env.AMQP_URL, logger);
		await progress.listenTo(connected);
		broker = connected;
	} catch (err) {
		logger.warn({ event: "broker.unavailable", err }, "live progress polls for now");
		await connected?.close().catch(() => {});
		setTimeout(listenForProgress, BROKER_RETRY_MS).unref();
	}
}

const app = createApp({ db, scoped, log: logger, mailer, storage, progress });

app.listen(env.PORT, (server) => {
	logger.info({ url: `http://${server.hostname}:${server.port}` }, "http listening");
});
serveMetrics(pool, logger);
// Only the user app shows live progress.
if (env.SURFACE !== "admin") void listenForProgress();

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
	// A second Ctrl-C should not start a second teardown.
	if (shuttingDown) return;
	shuttingDown = true;

	logger.info({ signal }, "shutting down");
	await app.stop();
	await broker?.close();
	await pool.end();
	process.exit(0);
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.on(signal, () => void shutdown(signal));
}
