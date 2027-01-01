import { AMQPSession } from "@cloudamqp/amqp-client";
import type { Logger } from "./logger";

/** Every API copy listens here to learn that a job changed. Losing a message is fine. */
const PROGRESS_EXCHANGE = "progress";
export const DEAD_QUEUE = "convert.dead";
const PUBLISH_TIMEOUT_MS = 5_000;

export type Publish = (queue: string, message: object) => Promise<void>;

export interface Broker {
	declareQueue(name: string, consumerTimeoutMs: number): Promise<void>;
	/** Resolves when RabbitMQ has the message on disk, and rejects otherwise. */
	publish: Publish;
	consume(queue: string, handle: (message: unknown) => Promise<void>): Promise<void>;
	announce(jobId: string): Promise<void>;
	onAnnouncement(listener: (jobId: string) => void): Promise<void>;
	close(): Promise<void>;
}

async function withTimeout<T>(work: Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(
			() => reject(new Error("RabbitMQ did not confirm in time")),
			PUBLISH_TIMEOUT_MS,
		);
	});

	try {
		return await Promise.race([work, late]);
	} finally {
		clearTimeout(timer);
	}
}

export async function connectBroker(url: string, log: Logger): Promise<Broker> {
	// The private announcement queue dies with its connection, so it is made anew each time.
	let listen: (() => Promise<void>) | undefined;
	const session = await AMQPSession.connect(url, {
		reconnectInterval: 1_000,
		maxReconnectInterval: 30_000,
		onconnect: () => {
			log.info({ event: "broker.connected" }, "RabbitMQ connected");
			listen?.().catch((err: unknown) => {
				log.warn(
					{ event: "broker.listen_failed", err },
					"no live progress, polling instead",
				);
			});
		},
		ondisconnect: (err) => log.warn({ event: "broker.lost", err }, "RabbitMQ connection lost"),
	});
	const handles = new Map<string, Awaited<ReturnType<typeof session.queue>>>();
	const queue = async (name: string) => {
		const known = handles.get(name) ?? (await session.queue(name, { passive: true }));
		handles.set(name, known);

		return known;
	};
	const progress = await session.fanoutExchange(PROGRESS_EXCHANGE, { durable: true });

	return {
		async declareQueue(name, consumerTimeoutMs) {
			const args = {
				"x-queue-type": "quorum",
				"x-delivery-limit": 3,
				"x-consumer-timeout": consumerTimeoutMs,
				...(name !== DEAD_QUEUE && {
					"x-dead-letter-exchange": "",
					"x-dead-letter-routing-key": DEAD_QUEUE,
				}),
			};
			handles.set(name, await session.queue(name, { durable: true, arguments: args }));
		},
		async publish(name, message) {
			const target = await queue(name);
			await withTimeout(target.publish(JSON.stringify(message), { deliveryMode: 2 }));
		},
		async consume(name, handle) {
			await (await queue(name)).subscribe({ prefetch: 10 }, async (message) => {
				await handle(JSON.parse(message.bodyString() ?? "null"));
			});
		},
		async announce(jobId) {
			await withTimeout(progress.publish(jobId, { routingKey: "" }));
		},
		async onAnnouncement(listener) {
			listen = async () => {
				const own = await session.queue("", { exclusive: true, autoDelete: true });
				await own.bind(PROGRESS_EXCHANGE);
				await own.subscribe({ noAck: true }, (message) =>
					listener(message.bodyString() ?? ""),
				);
			};
			await listen();
		},
		close: () => session.stop(),
	};
}
