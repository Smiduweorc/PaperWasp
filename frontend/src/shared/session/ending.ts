import { client, queryClient } from "../api/client";
import { meQuery } from "./session";

/** A full load of the page, so that nothing of this person stays in memory. */
export async function signOut(): Promise<void> {
	await client.session.end.mutate();
	location.assign("/sign-in");
}

let lastPerson: string | undefined;

/** Loads who is signed in, for the router. */
export async function loadMe() {
	const me = await queryClient.ensureQueryData({ ...meQuery, revalidateIfStale: true });

	// Somebody else signed in after the session ended: they must not see the first one's files.
	if (me && lastPerson && lastPerson !== me.id) location.reload();
	lastPerson = me?.id ?? lastPerson;

	return me;
}

/** The server ended the session. */
export const forgetMe = (): void => {
	queryClient.setQueryData(meQuery.queryKey, null);
};
