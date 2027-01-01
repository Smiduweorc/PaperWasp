import { randomUUID } from "node:crypto";
import { AMQPClient, AMQPSession, type AMQPSubscription } from "@cloudamqp/amqp-client";
import type { Logger } from "./logger";

/** Every API copy listens here to learn that a job changed. Losing a message is fine. */
const PROGRESS_EXCHANGE = "progress";
export const DEAD_QUEUE = "convert.dead";
const ANSWER_TIMEOUT_MS = 5_000;
const HEAL_EVERY_MS = 15_000;
/** Without it, a connection that died silently would look open for hours. */
const HEARTBEAT_SECONDS = 30;

export type Publish = (queue: string, message: object) => Promise<void>;

export interface Broker {
	declareQueue(name: string, consumerTimeoutMs: number): Promise<void>;
	/** False while RabbitMQ is away. It reconnects by itself. */
	connected(): boolean;
	/** Resolves when RabbitMQ has the message in its queue, and rejects otherwise. */
	publish: Publish;
	consume(queue: string, handle: (message: unknown) => Promise<void>): Promise<void>;
	/**
	 * Makes missing queues anew and starts consumers again that RabbitMQ has stopped. Runs by
	 * itself as well. Returns how many messages wait in each declared queue, without those a
	 * worker holds.
	 */
	heal(): Promise<ReadonlyMap<string, number>>;
	announce(jobId: string): Promise<void>;
	onAnnouncement(listener: (jobId: string) => void): Promise<void>;
	close(): Promise<void>;
}

async function withTimeout<T>(work: Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(
			() => reject(new Error("RabbitMQ did not answer in time")),
			ANSWER_TIMEOUT_MS,
		);
	});

	try {
		return await Promise.race([work, late]);
	} finally {
		clearTimeout(timer);
	}
}

interface Consumer {
	queue: string;
	subscription: AMQPSubscription;
	start(): Promise<AMQPSubscription>;
}

/** Also true after a cancel by RabbitMQ, which leaves the channel open. */
const hasStopped = ({ subscription: { channel, consumerTag } }: Consumer) =>
	channel.closed || !channel.consumers.has(consumerTag);

/**
 * Declares the exchange and the queues, which changes nothing about those that exist. On a
 * connection of its own, because a session declares a queue only once.
 */
async function declareAll(
	url: string,
	queues: ReadonlyMap<string, Record<string, unknown>>,
): Promise<Map<string, number>> {
	const client = new AMQPClient(url);
	const connecting = client.connect();

	try {
		return await withTimeout(
			(async () => {
				const channel = await (await connecting).channel();
				const ready = new Map<string, number>();
				await channel.exchangeDeclare(PROGRESS_EXCHANGE, "fanout", { durable: true });

				for (const [name, args] of queues) {
					const { messageCount } = await channel.queueDeclare(
						name,
						{ durable: true },
						args,
					);
					ready.set(name, messageCount);
				}

				return ready;
			})(),
		);
	} finally {
		// Also closes a connection that opens only after the timeout.
		connecting.then(() => client.close()).catch(() => {});
	}
}

export async function connectBroker(url: string, log: Logger): Promise<Broker> {
	const queues = new Map<string, Record<string, unknown>>();
	const consumers: Consumer[] = [];
	const returned = new Set<string>();
	// The private announcement queue dies with its connection, so it is made anew each time.
	let listen: (() => Promise<void>) | undefined;
	const session = await AMQPSession.connect(url, {
		heartbeat: HEARTBEAT_SECONDS,
		reconnectInterval: 1_000,
		maxReconnectInterval: 30_000,
		// RabbitMQ may come back without its data. The session then restarts the consumers.
		beforeConnect: async () => {
			await declareAll(url, queues);
		},
		onconnect: () => {
			log.info({ event: "broker.connected" }, "RabbitMQ connected");
			listen?.().catch((err: unknown) => {
				log.warn(
					{ event: "broker.listen_failed", err },
					"no live progress, polling instead",
				);
			});
		},
		ondisconnect: (err) => {
			log.warn({ event: "broker.lost", reason: err?.message }, "RabbitMQ connection lost");
		},
		onreturn: ({ properties }) => {
			if (properties.messageId) returned.add(properties.messageId);
		},
	});
	const handles = new Map<string, Awaited<ReturnType<typeof session.queue>>>();
	const queue = async (name: string) => {
		const known = handles.get(name) ?? (await session.queue(name, { passive: true }));
		handles.set(name, known);

		return known;
	};
	const progress = await session.fanoutExchange(PROGRESS_EXCHANGE, { durable: true });

	async function heal(): Promise<ReadonlyMap<string, number>> {
		const ready = await declareAll(url, queues);

		for (const consumer of consumers) {
			// Without a connection, the session starts them when it is back.
			if (session.closed || !hasStopped(consumer)) continue;

			log.warn(
				{ event: "broker.consumer_restarted", queue: consumer.queue },
				"listening again",
			);
			await consumer.subscription.cancel();
			consumer.subscription = await consumer.start();
		}

		return ready;
	}

	let healing = false;
	const timer = setInterval(async () => {
		if (healing || session.closed) return;
		healing = true;

		try {
			// The client answers heartbeats but starts none, and RabbitMQ sends none while it has
			// messages for it. Somebody who only listens would be cut off without this.
			await withTimeout(session.fanoutExchange(PROGRESS_EXCHANGE, { durable: true }));
			await heal();
		} catch (err) {
			log.warn({ event: "broker.heal_failed", err }, "queues not checked, will try again");
		} finally {
			healing = false;
		}
	}, HEAL_EVERY_MS);
	timer.unref();

	return {
		connected: () => !session.closed,
		heal,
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
			queues.set(name, args);
		},
		async publish(name, message) {
			const target = await queue(name);
			const messageId = randomUUID();
			// RabbitMQ confirms a message without a queue too, but returns it first if mandatory.
			await withTimeout(
				target.publish(JSON.stringify(message), {
					deliveryMode: 2,
					mandatory: true,
					messageId,
				}),
			);
			if (returned.delete(messageId)) throw new Error(`RabbitMQ has no queue ${name}`);
		},
		async consume(name, handle) {
			const source = await queue(name);
			const start = () =>
				source.subscribe({ prefetch: 10 }, async (message) => {
					await handle(JSON.parse(message.bodyString() ?? "null"));
				});
			consumers.push({ queue: name, start, subscription: await start() });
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
		async close() {
			clearInterval(timer);
			await session.stop();
		},
	};
}
