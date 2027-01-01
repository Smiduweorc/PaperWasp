export type RefreshResult = "refreshed" | "ended";

export interface RefreshDeps {
	/** Runs one caller at a time, over all tabs of this browser. */
	lock: <T>(run: () => Promise<T>) => Promise<T>;
	/** Changes with every refresh, whichever tab did it. */
	currentToken: () => string | undefined;
	/** The HTTP status of the refresh call. */
	send: () => Promise<number>;
	wait: (ms: number) => Promise<void>;
}

const OVERLAP_WAIT_MS = 300;

/**
 * Each refresh token works once, and using one twice ends the session. So only one tab may
 * refresh, and the others have to notice that it is done. `usedToken` is the CSRF token the
 * refused call was sent with.
 */
export function createRefresher({ lock, currentToken, send, wait }: RefreshDeps) {
	return (usedToken: string | undefined): Promise<RefreshResult> =>
		lock(async () => {
			const token = currentToken();

			// The cookie lives as long as the session, so without it there is nothing to refresh.
			if (!token) return "ended";
			if (token !== usedToken) return "refreshed";

			const status = await send();

			if (status === 401) return "ended";
			if (status === 409) {
				// A tab without our lock was first. Its cookies arrive with its answer.
				await wait(OVERLAP_WAIT_MS);

				return "refreshed";
			}
			if (status !== 200) throw new Error(`The session could not be renewed (${status}).`);

			return "refreshed";
		});
}
