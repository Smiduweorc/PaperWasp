import { Elysia, NotFoundError, ParseError, ValidationError } from "elysia";
import { requestContext } from "../http/request";
import { AppError, type ErrorCode, HTTP_STATUS } from "../lib/errors";
import type { Logger } from "../lib/logger";
import type { ErrorBody } from "../openapi/schemas";

/**
 * Answers every error as `{ error: { code, message, requestId } }`, as `observe` does for tRPC. An
 * unexpected error is logged with its stack, and the caller gets a fixed message.
 *
 * Use it before any route, because an Elysia hook reaches only what is registered after it.
 * Unnamed, because Elysia runs a named plugin once, and a second app would log to the first one's
 * logger.
 */
export function httpErrors(root: Logger) {
	return new Elysia()
		.use(requestContext)
		.onError({ as: "scoped" }, ({ error, set, path, requestId }): typeof ErrorBody.infer => {
			const log = root.child({ requestId, transport: "rest" });
			const rejection = rejectionOf(error);

			if (rejection) {
				log.info({ path, code: rejection.code }, "rest rejected");
				set.status = HTTP_STATUS[rejection.code];
				if (rejection.code === "RATE_LIMITED") set.headers["retry-after"] = "30";

				return { error: { ...rejection, requestId } };
			}

			log.error({ path, err: error }, "rest failed");
			set.status = HTTP_STATUS.INTERNAL;

			return {
				error: { code: "INTERNAL", message: "Internal server error", requestId },
			};
		});
}

/**
 * What the caller may be told about an error, or undefined.
 *
 * Checks the class, because Elysia copies `code` from the error itself: an AppError and an
 * unmatched route are both "NOT_FOUND", and a database driver sets its own codes.
 */
function rejectionOf(error: unknown): { code: ErrorCode; message: string } | undefined {
	// An AppError coded INTERNAL is flattened, as tRPC's errorFormatter flattens it.
	if (error instanceof AppError && error.code !== "INTERNAL") {
		return { code: error.code, message: error.message };
	}

	// 400, as under tRPC; Elysia's own default is 422.
	if (error instanceof ValidationError) {
		return { code: "BAD_REQUEST", message: error.all.map(issueLine).join("\n") };
	}

	if (error instanceof ParseError) {
		return { code: "BAD_REQUEST", message: "Malformed request body" };
	}

	if (error instanceof NotFoundError) {
		return { code: "NOT_FOUND", message: "Route not found" };
	}

	return undefined;
}

/**
 * arktype puts the field's name only in its `summary`, which parseInput sends. This gives REST the
 * same line.
 */
function issueLine(issue: { path: string; message: string }): string {
	return issue.path === "root" ? issue.message : `${issue.path} ${issue.message}`;
}
