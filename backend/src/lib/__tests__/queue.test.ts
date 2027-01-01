import { randomUUID } from "node:crypto";
import { AMQPClient } from "@cloudamqp/amqp-client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { logger } from "../logger";
import { type Broker, connectBroker } from "../queue";

/** A RabbitMQ of the version in production: bun run db:up */
const url = process.env.TEST_AMQP_URL ?? "";

describe.skipIf(!url)("on a real RabbitMQ", () => {
	let queue: string;
	let broker: Broker;
	let seen: unknown[];

	async function deleteQueue() {
		const client = new AMQPClient(url);
		const channel = await (await client.connect()).channel();
		await channel.queueDelete(queue);
		await client.close();
	}

	beforeEach(async () => {
		queue = `test.${randomUUID()}`;
		seen = [];
		broker = await connectBroker(url, logger);
		await broker.declareQueue(queue, 60_000);
	});

	afterEach(async () => {
		await broker.close();
		await deleteQueue();
	});

	const listen = () => broker.consume(queue, async (message) => void seen.push(message));

	it("counts what waits, and hands it over", async () => {
		await broker.publish(queue, { taskId: "1" });
		await broker.publish(queue, { taskId: "2" });
		expect((await broker.heal()).get(queue)).toBe(2);

		await listen();
		await expect.poll(() => seen).toEqual([{ taskId: "1" }, { taskId: "2" }]);
		await expect.poll(async () => (await broker.heal()).get(queue)).toBe(0);
	});

	it("does not take a message for sent when its queue is gone", async () => {
		await deleteQueue();
		await expect(broker.publish(queue, { taskId: "1" })).rejects.toThrow("has no queue");

		await broker.heal();
		await broker.publish(queue, { taskId: "2" });
		expect((await broker.heal()).get(queue)).toBe(1);
	});

	it("listens again after its queue was deleted", async () => {
		await listen();
		await deleteQueue();
		await broker.heal();
		await broker.publish(queue, { taskId: "1" });
		await expect.poll(() => seen).toEqual([{ taskId: "1" }]);
	});
});
