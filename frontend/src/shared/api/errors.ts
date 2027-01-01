import { TRPCClientError } from "@trpc/client";

interface ServerError {
	code?: string;
	requestId?: string;
	confirmationRequired?: boolean;
}

function serverError(error: unknown): ServerError | undefined {
	return error instanceof TRPCClientError ? (error.data ?? undefined) : undefined;
}

export const errorCode = (error: unknown): string | undefined => serverError(error)?.code;

export const needsConfirmation = (error: unknown): boolean =>
	serverError(error)?.confirmationRequired === true;

/** The server's own sentence where it has one; otherwise what happened and what to do. */
export function describeError(error: unknown): string {
	const known = serverError(error);

	if (known?.code === "INTERNAL_SERVER_ERROR") {
		return `Something went wrong on the server. Try again. If it keeps happening, give support this number: ${known.requestId}`;
	}
	if (known) return (error as Error).message;
	if (error instanceof TRPCClientError) {
		return "Could not reach the server. Check your connection and try again.";
	}

	return error instanceof Error ? error.message : "Something went wrong. Try again.";
}
