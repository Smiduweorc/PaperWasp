import { type } from "arktype";
import { env } from "./config/env";
import { createDatabase } from "./db";
import { logger } from "./lib/logger";
import { count, serveMetrics } from "./lib/metrics";
import { connectBroker } from "./lib/queue";
import { deliver } from "./notifications/deliver";
import { NOTIFY_CONSUMER_TIMEOUT_MS, NOTIFY_QUEUE } from "./notifications/dispatch";
import { createTransport } from "./notifications/transport";

/** Sends webhooks and Discord messages, one attempt per queue message. */

if (env.NODE_ENV === "production" && !env.EGRESS_PROXY_URL) {
	throw new Error(
		"EGRESS_PROXY_URL is required in production: webhooks may only leave through it",
	);
}

const Message = type({ deliveryId: "string.uuid" });

const { db, pool } = createDatabase(env.DATABASE_URL, logger, 5);
const send = createTransport({
	proxyUrl: env.EGRESS_PROXY_URL,
	allowedHosts: env.WEBHOOK_ALLOWED_HOSTS,
});
const deps = { db, log: logger, send, webUrl: env.WEB_URL };
const broker = await connectBroker(env.AMQP_URL, logger);
const running = new Set<Promise<void>>();
let stopping = false;

async function handle(message: unknown): Promise<void> {
	const parsed = Message(message);

	if (parsed instanceof type.errors) {
		logger.error({ event: "delivery.bad_message" }, "message without a delivery ignored");
		return;
	}

	try {
		await deliver(deps, parsed.deliveryId);
	} catch (err) {
		// The row stays queued, and the Dispatcher sends it again after 10 minutes.
		logger.error(
			{ event: "delivery.crashed", deliveryId: parsed.deliveryId, err },
			"no result",
		);
	}
}

// Queue "notify": published by dispatchDeliveries. Retries are scheduled in PostgreSQL.
await broker.declareQueue(NOTIFY_QUEUE, NOTIFY_CONSUMER_TIMEOUT_MS);
await broker.consume(NOTIFY_QUEUE, (message) => {
	// Left without an answer, so RabbitMQ gives it to another Notifier when this one is gone.
	if (stopping) return new Promise(() => {});

	const work = handle(message);
	running.add(work);

	return work.finally(() => running.delete(work));
});
for (const outcome of ["delivered", "failed", "no_proxy"]) {
	count("paperwasp_deliveries_total", { outcome }, 0);
}
serveMetrics(pool, logger);
logger.info(
	{ event: "notifier.started", proxy: Boolean(env.EGRESS_PROXY_URL) },
	"notifier started",
);

async function shutdown(signal: string): Promise<void> {
	if (stopping) return;
	stopping = true;

	logger.info({ signal, running: running.size }, "shutting down");
	await Promise.all(running);
	await broker.close();
	await pool.end();
	process.exit(0);
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.on(signal, () => void shutdown(signal));
}
