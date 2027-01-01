import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type KeyboardEvent, useRef, useState } from "react";
import { trpc } from "../shared/api/client";
import { findSettings, settingAnchor } from "../shared/department/settingFields";
import { isUuid } from "../shared/search";
import { may, useDepartmentNames } from "../shared/session/departments";
import { useMe } from "../shared/session/session";
import { Dialog } from "../shared/ui/Dialog";
import { TextField } from "../shared/ui/Field";
import { mayOpen, placesFor } from "./places";
import styles from "./QuickSearch.module.css";

const PEOPLE_MAX = 6;

function Results({ text }: { text: string }) {
	const me = useMe();
	const has = (name: string) => name.toLowerCase().includes(text.toLowerCase());
	const maySeePeople = may(me, "people.view");
	const { list: departments } = useDepartmentNames();
	const roles = useQuery({ ...trpc.roles.list.queryOptions(), enabled: maySeePeople });
	const people = useQuery(
		trpc.people.list.queryOptions(
			{ search: text, limit: PEOPLE_MAX },
			{
				enabled: maySeePeople && text.length > 1 && !isUuid(text),
				placeholderData: keepPreviousData,
			},
		),
	);
	const places = placesFor(me).flatMap((group) => group.places);

	return (
		<>
			{isUuid(text) && mayOpen(me, "/conversions") && (
				<Link to="/conversions" search={{ about: text }}>
					Conversions with this number
				</Link>
			)}
			{places
				.filter(({ name }) => has(name))
				.map(({ to, name }) => (
					<Link key={to} to={to}>
						{name}
					</Link>
				))}
			{text !== "" &&
				mayOpen(me, "/settings") &&
				findSettings(text).map(({ key, name }) => (
					<Link key={key} to="/settings" hash={settingAnchor(key)}>
						{name} <span className="muted">Setting</span>
					</Link>
				))}
			{text !== "" &&
				people.data?.map(({ id, name, email }) => (
					<Link key={id} to="/people/$id" params={{ id }}>
						{name} <span className="muted">{email}</span>
					</Link>
				))}
			{text !== "" &&
				roles.data
					?.filter(({ name }) => has(name))
					.map(({ id, name }) => (
						<Link key={id} to="/roles/$id" params={{ id }}>
							{name} <span className="muted">Role</span>
						</Link>
					))}
			{text !== "" &&
				mayOpen(me, "/departments") &&
				departments
					.filter(({ name }) => has(name))
					.map(({ id, name }) => (
						<Link key={id} to="/departments/$id" params={{ id }}>
							{name} <span className="muted">Department</span>
						</Link>
					))}
		</>
	);
}

/** Goes to a page, person, role, department, setting or conversion by its name or number. */
export function QuickSearch({ onClose }: { onClose: () => void }) {
	const [typed, setTyped] = useState("");
	const list = useRef<HTMLDivElement>(null);
	const text = typed.trim();
	const links = () => [...(list.current?.querySelectorAll("a") ?? [])];

	const move = (event: KeyboardEvent) => {
		const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
		if (!step) return;
		event.preventDefault();
		const all = links();
		// From the field, up leads to the last one.
		const at = Math.max(
			all.indexOf(document.activeElement as HTMLAnchorElement),
			step > 0 ? -1 : 0,
		);
		all.at((at + step) % all.length)?.focus();
	};

	return (
		<Dialog title="Find" onClose={onClose}>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: the arrow keys only add to Tab. */}
			<div className="stack-tight" onKeyDown={move}>
				<form
					onSubmit={(event) => {
						event.preventDefault();
						links()[0]?.click();
					}}
				>
					<TextField
						label="Search for a page, person, role, department, setting or conversion number"
						type="search"
						autoComplete="off"
						spellCheck={false}
						maxLength={100}
						autoFocus
						value={typed}
						onChange={({ target }) => setTyped(target.value)}
					/>
				</form>
				{/* biome-ignore lint/a11y/useKeyWithClickEvents: Enter on a link is a click as well. */}
				{/* biome-ignore lint/a11y/noStaticElementInteractions: it only closes after a link was used. */}
				<div
					ref={list}
					className={styles.results}
					onClick={({ target }) => {
						if ((target as Element).closest("a")) onClose();
					}}
				>
					<Results text={text} />
				</div>
			</div>
		</Dialog>
	);
}
