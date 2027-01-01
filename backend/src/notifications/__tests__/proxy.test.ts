import { execFile } from "node:child_process";
import { type AddressInfo, connect, createServer, type Server } from "node:net";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createTransport } from "../transport";
import { type Receiver, respond, startReceiver } from "./receiver";

const run = promisify(execFile);
const CHILD = new URL("./proxyChild.ts", import.meta.url).pathname;

let receiver: Receiver;
let proxy: Server;
let proxyUrl: string;
/** What the proxy was asked for. */
let asked: string[];

/** Opens tunnels to `hook.test` only, which no name server knows. */
beforeAll(async () => {
	receiver = await startReceiver();
	proxy = createServer((client) => {
		client.on("error", () => {});
		client.once("data", (head) => {
			const [line = ""] = head.toString().split("\r\n");
			asked.push(line);

			if (!line.startsWith("CONNECT hook.test:443 ")) {
				client.end("HTTP/1.1 407 Request rejected by proxy\r\ncontent-length: 0\r\n\r\n");
				return;
			}

			const upstream = connect(receiver.port, "127.0.0.1", () => {
				client.write("HTTP/1.1 200 OK\r\n\r\n");
				client.pipe(upstream).pipe(client);
			});
			upstream.on("error", () => client.destroy());
		});
	});
	await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
	proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
});
afterAll(() => {
	receiver.close();
	proxy.close();
});
beforeEach(() => {
	asked = [];
	receiver.received.length = 0;
	receiver.answer = respond(200);
});

async function send(through: string, urls: string[], env: Record<string, string> = {}) {
	const { stdout } = await run("bun", [CHILD, through, receiver.ca, ...urls], {
		env: { ...process.env, ...env },
	});

	return JSON.parse(stdout) as string[];
}

it("asks the proxy for a new tunnel each time", async () => {
	expect(await send(proxyUrl, ["https://hook.test/a", "https://hook.test/b"])).toEqual([
		"200",
		"200",
	]);
	expect(asked).toEqual(["CONNECT hook.test:443 HTTP/1.1", "CONNECT hook.test:443 HTTP/1.1"]);
	expect(receiver.received.map(({ path }) => path)).toEqual(["/a", "/b"]);
});

it("does not follow a redirect", async () => {
	receiver.answer = respond(302, "moved", { location: "https://hook.test/next" });

	expect(await send(proxyUrl, ["https://hook.test/a"])).toEqual(["302 moved"]);
	expect(receiver.received).toHaveLength(1);
});

it("reports a refusal, and sends nothing without https", async () => {
	expect(await send(proxyUrl, ["https://10.0.0.1/a", "http://hook.test/a"])).toEqual([
		"Error ERR_PROXY_TUNNEL",
		"RefusedAddressError Error",
	]);
	expect(receiver.received).toHaveLength(0);
});

const direct = () => `https://127.0.0.1:${receiver.port}/a`;

it("sends nothing when the proxy is down", async () => {
	expect(await send("http://127.0.0.1:1", [direct()])).toEqual(["ProxyUnavailableError Error"]);
	expect(receiver.received).toHaveLength(0);
});

// Bun 1.5.0 obeys NO_PROXY even when a proxy is passed to fetch.
it("goes through the proxy whatever NO_PROXY says", async () => {
	const everything = { NO_PROXY: "*", no_proxy: "*" };

	expect(await send(proxyUrl, [direct()], everything)).toEqual(["Error ERR_PROXY_TUNNEL"]);
	expect(asked).toEqual([`CONNECT 127.0.0.1:${receiver.port} HTTP/1.1`]);
	expect(receiver.received).toHaveLength(0);
});

it("refuses to run where the proxy would be ignored", () => {
	expect(() => createTransport({ proxyUrl })).toThrow("needs Bun");
});
