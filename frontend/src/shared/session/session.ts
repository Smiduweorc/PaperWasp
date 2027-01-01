import { queryOptions, useQuery } from "@tanstack/react-query";
import type { inferOutput } from "@trpc/tanstack-react-query";
import { client, queryClient, type trpc } from "../api/client";
import { csrfToken } from "../api/csrf";
import { errorCode } from "../api/errors";

export type Me = inferOutput<typeof trpc.account.me>;

/** The tokens cannot be read here, so "who am I?" is a question for the server. */
async function askWhoIAm(): Promise<Me | null> {
	if (!csrfToken()) return null;

	try {
		return await client.account.me.query();
	} catch (error) {
		if (errorCode(error) === "UNAUTHORIZED") return null;

		throw error;
	}
}

export const meQuery = queryOptions({
	queryKey: ["me"],
	queryFn: askWhoIAm,
	staleTime: 60_000,
});

/** For the pages behind the sign-in, which the router only opens with a session. */
export function useMe(): Me {
	const me = useQuery(meQuery).data;

	if (!me) throw new Error("This page was opened without a session");

	return me;
}

/** After signing in or out: what was seen as somebody else must not stay. */
export async function forgetEverything(): Promise<void> {
	await queryClient.cancelQueries();
	queryClient.clear();
}

/** Only paths of this app, so that a link cannot send a person elsewhere after sign-in. */
export function safePath(next: unknown): string {
	if (typeof next !== "string" || !next.startsWith("/")) return "/";

	const url = URL.parse(next, location.origin);

	return url?.origin === location.origin ? `${url.pathname}${url.search}` : "/";
}
