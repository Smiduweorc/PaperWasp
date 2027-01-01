import { useQuery } from "@tanstack/react-query";
import { Link, Outlet } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { trpc } from "../shared/api/client";
import { ConfirmCodes } from "../shared/session/ConfirmCodes";
import { useMe } from "../shared/session/session";
import { PlaceIcon } from "../shared/ui/PlaceIcon";
import { placeClass, placeGroupClass, Shell } from "../shared/ui/Shell";
import { WaitingRequests } from "../shared/waiting";
import { COUNTED_MAX, useMatters, usePendingApprovals } from "./attention/useMatters";
import styles from "./Frame.module.css";
import { type PlacePath, placesFor } from "./places";
import { QuickSearch } from "./QuickSearch";

function Count({ value, what }: { value?: number | undefined; what?: string }) {
	if (!value) return null;

	return (
		<span className={styles.count}>
			{value >= COUNTED_MAX ? `${COUNTED_MAX}+` : value}
			<span className="visually-hidden"> {what}</span>
		</span>
	);
}

function Places() {
	const me = useMe();
	const counts: Partial<Record<PlacePath, { value: number | undefined; what: string }>> = {
		"/": { value: useMatters().matters.length, what: "for your attention" },
		"/approvals": { value: usePendingApprovals(), what: "waiting for approval" },
	};

	return placesFor(me).map(({ group, places }) => (
		<div key={places[0]?.to} className={group ? placeGroupClass : undefined}>
			{group && <p>{group}</p>}
			{places.map(({ to, name, icon }) => (
				<Link
					key={to}
					to={to}
					className={placeClass}
					activeOptions={{ exact: to === "/", includeSearch: false }}
				>
					<PlaceIcon name={icon} />
					{name}
					<Count {...counts[to]} />
				</Link>
			))}
		</div>
	));
}

const linkTo = (id: string) => (
	<Link to="/approvals/$id" params={{ id }}>
		Open the request
	</Link>
);

/** Pages say when a change already waits, instead of taking the same one again. */
function OwnRequests({ children }: { children: ReactNode }) {
	const own = useQuery({
		...trpc.approvals.list.queryOptions({ mine: true, status: "pending", limit: COUNTED_MAX }),
		refetchInterval: 60_000,
	});
	const list = (own.data ?? []).map(({ id, action, input }) => ({
		id,
		action,
		input: input as Record<string, unknown>,
	}));

	return (
		<WaitingRequests value={{ list, updatedAt: own.dataUpdatedAt, linkTo }}>
			{children}
		</WaitingRequests>
	);
}

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);

export function Frame() {
	const [isSearching, setSearching] = useState(false);

	useEffect(() => {
		const open = (event: KeyboardEvent) => {
			if (event.key.toLowerCase() !== "k" || !(event.ctrlKey || event.metaKey)) return;
			event.preventDefault();
			// A dialog is open already, and there is never one on top of another.
			if (!document.querySelector("dialog[open]")) setSearching(true);
		};
		addEventListener("keydown", open);

		return () => removeEventListener("keydown", open);
	}, []);

	return (
		<Shell
			name="Administration"
			small="menu"
			places={<Places />}
			before={
				<button type="button" className={styles.find} onClick={() => setSearching(true)}>
					Find <kbd>{IS_MAC ? "Cmd K" : "Ctrl K"}</kbd>
				</button>
			}
		>
			<OwnRequests>
				<Outlet />
			</OwnRequests>
			{isSearching && <QuickSearch onClose={() => setSearching(false)} />}
			<ConfirmCodes
				authenticatorLink={<Link to="/account">Set up an authenticator app</Link>}
			/>
		</Shell>
	);
}
