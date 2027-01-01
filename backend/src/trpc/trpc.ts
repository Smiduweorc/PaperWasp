import { initTRPC, TRPCError } from "@trpc/server";
import { getHTTPStatusCodeFromError } from "@trpc/server/http";
import { csrfTokensMatch } from "../http/csrf";
import { AppError, type ErrorCode, HTTP_STATUS } from "../lib/errors";
import { observeRequest } from "../lib/metrics";
import type { Context } from "./context";

const TRPC_CODE: Record<ErrorCode, TRPCError["code"]> = {
	BAD_REQUEST: "BAD_REQUEST",
	UNAUTHORIZED: "UNAUTHORIZED",
	FORBIDDEN: "FORBIDDEN",
	NOT_FOUND: "NOT_FOUND",
	CONFLICT: "CONFLICT",
	CONFIRMATION_REQUIRED: "FORBIDDEN",
	RATE_LIMITED: "TOO_MANY_REQUESTS",
	UNAVAILABLE: "SERVICE_UNAVAILABLE",
	INTERNAL: "INTERNAL_SERVER_ERROR",
};

const t = initTRPC.context<Context>().create({
	/**
	 * tRPC would send a thrown error's message and stack to the client, such as the SQL of a failed
	 * query. Internal errors get a fixed message here. The log has the full error under the same
	 * request id.
	 */
	errorFormatter({ shape, error, ctx }) {
		const isInternal = error.code === "INTERNAL_SERVER_ERROR";
		const { stack: _stack, ...data } = shape.data as typeof shape.data & { stack?: string };

		return {
			...shape,
			message: isInternal ? "Internal server error" : shape.message,
			data: {
				...data,
				requestId: ctx?.requestId,
				// tRPC has no code of its own for "enter your codes again".
				confirmationRequired:
					error.cause instanceof AppError && error.cause.code === "CONFIRMATION_REQUIRED",
			},
		};
	},
});

export const router = t.router;
export const mergeRouters = t.mergeRouters;
export const createCallerFactory = t.createCallerFactory;

function statusOf(result: { ok: true } | { ok: false; error: TRPCError }): number {
	if (result.ok) return 200;
	const { cause } = result.error;

	return cause instanceof AppError
		? HTTP_STATUS[cause.code]
		: getHTTPStatusCodeFromError(result.error);
}

/**
 * Logs each procedure call, and translates an AppError into a tRPC code. tRPC would answer it with
 * 500. An AppError is logged at info without a stack, any other error at error with one.
 */
const observe = t.middleware(async ({ ctx, next, path, type }) => {
	const startedAt = performance.now();
	const result = await next();
	const durationMs = Math.round(performance.now() - startedAt);

	observeRequest(`/trpc/${path}`, type, statusOf(result), startedAt);

	if (result.ok) {
		ctx.log.info({ procedure: path, type, durationMs }, "trpc ok");

		return result;
	}

	const { error } = result;
	const cause = error.cause;

	if (cause instanceof AppError) {
		ctx.log.info({ procedure: path, type, durationMs, code: cause.code }, "trpc rejected");

		throw new TRPCError({ code: TRPC_CODE[cause.code], message: cause.message, cause });
	}

	if (error.code === "INTERNAL_SERVER_ERROR") {
		ctx.log.error({ procedure: path, type, durationMs, err: cause ?? error }, "trpc failed");
	} else {
		// Input that failed validation ends here too, like the guards below.
		ctx.log.info({ procedure: path, type, durationMs, code: error.code }, "trpc rejected");
	}

	return result;
});

/**
 * The CSRF check, for mutations of a caller who was authenticated by a cookie. A bearer header is
 * exempt: another site's page cannot set it.
 */
const csrfGuard = t.middleware(({ ctx, type, next }) => {
	if (
		type === "mutation" &&
		ctx.actorSource === "cookie" &&
		!csrfTokensMatch(ctx.csrf.cookie, ctx.csrf.header)
	) {
		ctx.log.warn({ event: "csrf.denied" }, "mutation refused: bad or missing CSRF token");

		throw new TRPCError({ code: "FORBIDDEN", message: "CSRF token missing or invalid" });
	}

	return next();
});

/** Also for anonymous callers. */
export const publicProcedure = t.procedure.use(observe).use(csrfGuard);

/** Requires a signed-in caller, and narrows `ctx.actor` to `Actor`. */
export const protectedProcedure = publicProcedure.use(({ ctx, next }) => {
	if (!ctx.actor) {
		throw new TRPCError({ code: "UNAUTHORIZED", message: "You must be signed in" });
	}

	return next({ ctx: { ...ctx, actor: ctx.actor } });
});
