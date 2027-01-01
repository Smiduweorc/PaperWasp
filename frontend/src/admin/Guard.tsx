import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useMe } from "../shared/session/session";
import { NoAccess } from "../shared/ui/Lost";
import { mayOpen, type PlacePath } from "./places";

/** Says that a page is not for this person. The server refuses its data anyway. */
export function Guard({ place, children }: { place: PlacePath; children: ReactNode }) {
	const me = useMe();

	return mayOpen(me, place) ? (
		children
	) : (
		<NoAccess way={<Link to="/">Go to the overview</Link>} />
	);
}
