import { type Type, type } from "arktype";

/**
 * Services throw these and know nothing about tRPC or REST; each translates the code into
 * its own status. Anything that is not an AppError is a bug: logged in full, and answered
 * with nothing but a request id.
 */
export type ErrorCode =
	| "BAD_REQUEST"
	| "UNAUTHORIZED"
	| "FORBIDDEN"
	| "NOT_FOUND"
	| "CONFLICT"
	| "CONFIRMATION_REQUIRED"
	| "RATE_LIMITED"
	| "UNAVAILABLE"
	| "INTERNAL";

/**
 * The HTTP status the REST twins answer each code with: the same ones tRPC uses for the
 * same AppError, so the two never disagree. See rest/errors.ts.
 */
export const HTTP_STATUS: Record<ErrorCode, number> = {
	BAD_REQUEST: 400,
	UNAUTHORIZED: 401,
	FORBIDDEN: 403,
	NOT_FOUND: 404,
	CONFLICT: 409,
	CONFIRMATION_REQUIRED: 403,
	RATE_LIMITED: 429,
	INTERNAL: 500,
	UNAVAILABLE: 503,
};

export class AppError extends Error {
	readonly code: ErrorCode;

	constructor(code: ErrorCode, message: string) {
		super(message);
		this.name = "AppError";
		this.code = code;
	}
}

/** Services check their own input, so every entry point gets the same rules. */
export function parseInput<T extends Type>(schema: T, input: unknown): T["infer"] {
	const result = schema(input);

	if (result instanceof type.errors) {
		throw new AppError("BAD_REQUEST", result.summary);
	}

	return result as T["infer"];
}

/** Postgres: unique_violation. */
const UNIQUE_VIOLATION = "23505";

/**
 * Inserting and catching this beats looking first: two requests can both look and find
 * nothing. Drizzle wraps driver errors, so the code can sit a level or two down.
 */
export function isUniqueViolation(error: unknown): boolean {
	let current: unknown = error;

	for (let depth = 0; current && depth < 5; depth++) {
		const { code, cause } = current as { code?: unknown; cause?: unknown };

		if (code === UNIQUE_VIOLATION) return true;

		current = cause;
	}

	return false;
}
