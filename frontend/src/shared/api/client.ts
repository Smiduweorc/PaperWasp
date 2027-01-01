import type { AppRouter } from "@paperwasp/backend/trpc";
import { QueryClient } from "@tanstack/react-query";
import {
	createTRPCClient,
	httpBatchLink,
	httpBatchStreamLink,
	splitLink,
	type TRPCClient,
	type TRPCClientError,
	type TRPCLink,
} from "@trpc/client";
import { observable } from "@trpc/server/observable";
import { createTRPCOptionsProxy, type TRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { requestConfirmation } from "./confirmation";
import { csrfToken } from "./csrf";
import { errorCode, needsConfirmation } from "./errors";
import { createRefresher } from "./refresh";

const TRPC_URL = "/trpc";
/** Short enough for every proxy's limit on a request line. */
const URL_LENGTH_MAX = 4_000;

function csrfHeader(): Record<string, string> {
	const token = csrfToken();

	return token ? { "x-csrf-token": token } : {};
}

export const refreshSession = createRefresher({
	lock: (run) => navigator.locks.request("paperwasp.refresh", run),
	currentToken: csrfToken,
	send: async () =>
		(
			await fetch(`${TRPC_URL}/session.refresh`, {
				method: "POST",
				headers: { "content-type": "application/json", ...csrfHeader() },
			})
		).status,
	wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});

const endedListeners = new Set<() => void>();

/** Called when the server says that this browser is no longer signed in. */
export function onSessionEnded(listener: () => void): () => void {
	endedListeners.add(listener);

	return () => endedListeners.delete(listener);
}

/** Renews the session if it can. False when the person has to sign in again. */
export async function renewSession(usedToken: string | undefined): Promise<boolean> {
	if ((await refreshSession(usedToken)) === "refreshed") return true;

	for (const listener of endedListeners) listener();

	return false;
}

type Failure = TRPCClientError<AppRouter>;

/** Repeats a call once after `fix`. A refused call changed nothing, so that is safe. */
function retryAfter(
	applies: (error: Failure, type: string, path: string) => boolean,
	fix: (usedToken: string | undefined) => Promise<boolean>,
): TRPCLink<AppRouter> {
	return () =>
		({ op, next }) =>
			observable((observer) => {
				const usedToken = csrfToken();
				const again = (fixed: boolean, error: Failure) => {
					if (fixed) current = next(op).subscribe(observer);
					else observer.error(error);
				};
				let current = next(op).subscribe({
					next: (value) => observer.next(value),
					complete: () => observer.complete(),
					error(error) {
						if (!applies(error, op.type, op.path)) observer.error(error);
						else
							fix(usedToken).then(
								(fixed) => again(fixed, error),
								() => again(false, error),
							);
					},
				});

				return () => current.unsubscribe();
			});
}

const renewLink = retryAfter(
	(error, _type, path) => errorCode(error) === "UNAUTHORIZED" && !path.startsWith("session."),
	renewSession,
);

/** Only for actions. A list that refreshes itself must not open a dialog. */
const confirmLink = retryAfter(
	(error, type) => type === "mutation" && needsConfirmation(error),
	requestConfirmation,
);

const linkOptions = { url: TRPC_URL, headers: csrfHeader, maxURLLength: URL_LENGTH_MAX };

/**
 * `AppRouter` is a type-only import, so no server code reaches the bundle. The annotations
 * here and on `trpc` are required: the inferred type cannot be named from this package.
 */
export const client: TRPCClient<AppRouter> = createTRPCClient<AppRouter>({
	links: [
		confirmLink,
		renewLink,
		splitLink({
			condition: ({ path }) => path === "audit.export",
			true: httpBatchStreamLink(linkOptions),
			false: httpBatchLink(linkOptions),
		}),
	],
});

export const queryClient = new QueryClient({
	defaultOptions: {
		// Answers from the server do not change by asking again; a lost connection may.
		queries: {
			retry: (count, error) => count < 1 && errorCode(error) === undefined,
			staleTime: 10_000,
		},
	},
});

export const trpc: TRPCOptionsProxy<AppRouter> = createTRPCOptionsProxy<AppRouter>({
	client,
	queryClient,
});
