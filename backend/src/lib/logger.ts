import { randomUUID } from "node:crypto";
import { DrizzleQueryError } from "drizzle-orm";
import pino, { type Logger } from "pino";
import { env } from "../config/env";

export type { Logger };

/**
 * pino redacts only the paths listed here. Log ids and not objects, because a new secret field
 * would be printed.
 */
const REDACT = [
	"password",
	"*.password",
	"passwordHash",
	"*.passwordHash",
	"token",
	"*.token",
	"accessToken",
	"*.accessToken",
	"refreshToken",
	"*.refreshToken",
	"authorization",
	"*.authorization",
	"cookie",
	"*.cookie",
	"headers.authorization",
	"headers.cookie",
];

/**
 * Drizzle puts a query's parameters in the error message, and tRPC copies it: emails and hashes
 * would be logged. Keeps only the SQL and what Postgres said.
 */
export function serializeError(error: Error): unknown {
	for (let cause: unknown = error; cause instanceof Error; cause = cause.cause) {
		if (cause instanceof DrizzleQueryError) {
			const { message, stack, code } = (cause.cause ?? {}) as Partial<NodeJS.ErrnoException>;

			return { type: "DrizzleQueryError", message, code, query: cause.query, stack };
		}
	}

	return pino.stdSerializers.err(error);
}

/**
 * One JSON object per line on stdout. Development uses pino-pretty, which takes one more thread.
 */
export const logger: Logger = pino({
	level: env.LOG_LEVEL,
	base: { service: env.SERVICE_NAME, env: env.NODE_ENV },
	serializers: { err: serializeError },
	redact: { paths: REDACT, censor: "[redacted]" },
	...(env.NODE_ENV === "development"
		? {
				transport: {
					target: "pino-pretty",
					options: {
						colorize: true,
						translateTime: "HH:MM:ss.l",
						ignore: "pid,hostname,service,env",
					},
				},
			}
		: {}),
});

/**
 * Reuses the caller's `x-request-id`, so that a trace continues through a gateway. The length is
 * limited because callers choose the value.
 */
export function requestIdFrom(inbound: string | null | undefined): string {
	if (inbound && inbound.length > 0 && inbound.length <= 200) {
		return inbound;
	}

	return randomUUID();
}
