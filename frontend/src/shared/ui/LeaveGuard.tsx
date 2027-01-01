import { useBlocker } from "@tanstack/react-router";
import { count } from "../format";
import { Button } from "./Button";
import { Dialog, DialogActions } from "./Dialog";

/** Parts of the address that decide what is on the page. A filter of the list beside it does not. */
const PLACES = ["tab", "for", "department"] as const;

interface Place {
	pathname: string;
	search: unknown;
}

const isElsewhere = (from: Place, to: Place): boolean =>
	from.pathname !== to.pathname ||
	PLACES.some(
		(key) =>
			(from.search as Record<string, unknown>)[key] !==
			(to.search as Record<string, unknown>)[key],
	);

/** Asks before changes are lost. Not when the session has ended: then there is no choice. */
export function LeaveGuard({ changes }: { changes: number }) {
	const { status, proceed, reset } = useBlocker({
		shouldBlockFn: ({ current, next }) =>
			next.pathname !== "/sign-in" && isElsewhere(current, next),
		withResolver: true,
	});

	if (status !== "blocked") return null;

	return (
		<Dialog title="Leave without saving?" onClose={reset}>
			<p>
				{count(changes, "change")} on this page {changes === 1 ? "is" : "are"} not saved and
				will be lost.
			</p>
			<DialogActions>
				<Button kind="danger" onClick={proceed}>
					Leave without saving
				</Button>
				<Button onClick={reset}>Stay on this page</Button>
			</DialogActions>
		</Dialog>
	);
}
