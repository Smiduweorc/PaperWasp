import { type LookupOptions, lookup } from "node:dns";
import type { IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import ipaddr from "ipaddr.js";
import type { OutgoingRequest } from "./message";

const TIMEOUT_MS = 15_000;
const REPLY_BYTES_MAX = 4_096;

export interface Reply {
	status: number;
	retryAfter: string | null;
	/** The first 4 KB of a failure. Empty after success. */
	body: string;
}

/** Sends one POST. Never follows a redirect. */
export type Transport = (request: OutgoingRequest) => Promise<Reply>;

export interface TransportOptions {
	/** Every request goes through it, and none goes out when it is down. */
	proxyUrl?: string | undefined;
	/** Host names that may be private when there is no proxy. */
	allowedHosts?: readonly string[];
	/** For tests: a certificate to trust. */
	ca?: string;
	timeoutMs?: number;
}

/** The address is private, reserved, or not https. */
export class RefusedAddressError extends Error {}

/** Our own proxy is down, which says nothing about the receiver. */
export class ProxyUnavailableError extends Error {}

export const isSuccess = (status: number) => status >= 200 && status < 300;

const isPublic = (address: string) => ipaddr.process(address).range() === "unicast";

async function readStart(body: AsyncIterable<Uint8Array>): Promise<string> {
	const chunks: Uint8Array[] = [];
	let size = 0;

	for await (const chunk of body) {
		chunks.push(chunk);
		size += chunk.length;
		if (size >= REPLY_BYTES_MAX) break;
	}

	return Buffer.concat(chunks).subarray(0, REPLY_BYTES_MAX).toString("utf8");
}

function requireHttps(url: string): URL {
	const parsed = new URL(url);

	if (parsed.protocol !== "https:") throw new RefusedAddressError("Not https");

	return parsed;
}

const PROXY_DOWN = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH"]);

function throughProxy({ proxyUrl, ca, timeoutMs = TIMEOUT_MS }: TransportOptions): Transport {
	// Other runtimes ignore fetch's `proxy` and would connect directly.
	if (!process.versions.bun) throw new Error("The egress proxy needs Bun");

	// Bun obeys NO_PROXY even for an explicit `proxy`, and would connect directly.
	delete process.env.NO_PROXY;
	delete process.env.no_proxy;

	return async ({ url, headers, body }) => {
		requireHttps(url);

		try {
			const response = await fetch(url, {
				method: "POST",
				headers,
				body,
				redirect: "manual",
				signal: AbortSignal.timeout(timeoutMs),
				proxy: proxyUrl,
				// A kept connection would skip the proxy's check of the next request.
				keepalive: false,
				...(ca && { tls: { ca } }),
			} as RequestInit);

			const { status, body: stream } = response;

			if (isSuccess(status)) await stream?.cancel();

			return {
				status,
				retryAfter: response.headers.get("retry-after"),
				body: stream && !isSuccess(status) ? await readStart(stream) : "",
			};
		} catch (error) {
			// With a proxy these can only be about the proxy: it does the rest of the connecting.
			if (PROXY_DOWN.has((error as NodeJS.ErrnoException).code ?? "")) {
				throw new ProxyUnavailableError("The egress proxy cannot be reached", {
					cause: error,
				});
			}

			throw error;
		}
	};
}

/** Connects only to addresses it has checked, so a name cannot change its answer in between. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
	const all: LookupOptions & { all: true } = { ...(options as LookupOptions), all: true };

	lookup(hostname, all, (error, addresses) => {
		const [first] = addresses ?? [];

		if (error || !first) {
			callback(error ?? new Error("No address"), "", 0);
		} else if (!addresses.every(({ address }) => isPublic(address))) {
			callback(new RefusedAddressError("Private address"), "", 0);
		} else if (options.all) {
			callback(null, addresses);
		} else {
			callback(null, first.address, first.family);
		}
	});
};

function direct({ allowedHosts = [], ca, timeoutMs = TIMEOUT_MS }: TransportOptions): Transport {
	return async ({ url, headers, body }) => {
		const target = requireHttps(url);
		const host = target.hostname.replace(/^\[|\]$/g, "");
		const isAllowed = allowedHosts.includes(host);

		// A bare address is never looked up.
		if (!isAllowed && ipaddr.isValid(host) && !isPublic(host)) {
			throw new RefusedAddressError("Private address");
		}

		const signal = AbortSignal.timeout(timeoutMs);
		const response = await new Promise<IncomingMessage>((resolve, reject) => {
			httpsRequest(target, {
				method: "POST",
				headers,
				agent: false,
				signal,
				...(ca && { ca }),
				...(!isAllowed && { lookup: publicLookup }),
			})
				.on("response", resolve)
				.on("error", reject)
				.end(body);
		});

		const status = response.statusCode ?? 0;

		try {
			return {
				status,
				retryAfter: response.headers["retry-after"] ?? null,
				body: isSuccess(status) ? "" : await readStart(response),
			};
		} catch (error) {
			// Stopped by the timeout, the stream only says that the connection was reset.
			throw signal.aborted ? signal.reason : error;
		} finally {
			response.destroy();
		}
	};
}

export const createTransport = (options: TransportOptions): Transport =>
	options.proxyUrl ? throughProxy(options) : direct(options);
