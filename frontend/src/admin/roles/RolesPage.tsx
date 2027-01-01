import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useMatchRoute, useNavigate } from "@tanstack/react-router";
import { type DragEvent, useState } from "react";
import { client, trpc } from "../../shared/api/client";
import { count } from "../../shared/format";
import { may } from "../../shared/session/departments";
import { useMe } from "../../shared/session/session";
import { ActionDialog } from "../../shared/ui/ActionDialog";
import { Button } from "../../shared/ui/Button";
import { TextField } from "../../shared/ui/Field";
import { Menu, MenuItem } from "../../shared/ui/Menu";
import { Page } from "../../shared/ui/Page";
import { RecordRow, Records, recordLink } from "../../shared/ui/Records";
import { Split } from "../../shared/ui/Split";
import { Loaded, Problem } from "../../shared/ui/States";
import { useAction } from "../../shared/useAction";
import { Guard } from "../Guard";
import { myRank, type RoleRow } from "../people/rank";
import { moved } from "./order";
import styles from "./RolesPage.module.css";

function NewRole({ onClose }: { onClose: () => void }) {
	const [name, setName] = useState("");
	const navigate = useNavigate();

	return (
		<ActionDialog
			title="New role"
			action="Create role"
			run={() => client.roles.create.mutate({ name: name.trim(), permissions: [] })}
			onDone={(role) => {
				if ("id" in role) void navigate({ to: "/roles/$id", params: { id: role.id } });
			}}
			onClose={onClose}
		>
			<TextField
				label="Name"
				hint="A new role has no permissions. You choose them next."
				required
				maxLength={100}
				value={name}
				onChange={({ target }) => setName(target.value)}
			/>
		</ActionDialog>
	);
}

interface RowProps {
	role: RoleRow;
	/** Its place among the roles that can be moved, or -1. */
	place: number;
	last: number;
	onMove: (from: number, to: number) => void;
}

const Grip = () => (
	<svg width="20" height="18" viewBox="-4 0 20 18" aria-hidden="true" className={styles.grip}>
		<path d="M3 4h0M9 4h0M3 9h0M9 9h0M3 14h0M9 14h0" />
	</svg>
);

function MoveMenu({ role, place, last, onMove }: RowProps) {
	return (
		<Menu label={`Move ${role.name}`}>
			{place > 0 && (
				<>
					<MenuItem onClick={() => onMove(place, 0)}>Move to the top</MenuItem>
					<MenuItem onClick={() => onMove(place, place - 1)}>Move up</MenuItem>
				</>
			)}
			{place < last && (
				<>
					<MenuItem onClick={() => onMove(place, place + 1)}>Move down</MenuItem>
					<MenuItem onClick={() => onMove(place, last)}>Move to the bottom</MenuItem>
				</>
			)}
		</Menu>
	);
}

/** Dragging is a shortcut; the menu does the same for the keyboard and for touch. */
function Row({ role, place, last, onMove }: RowProps) {
	const [isTarget, setTarget] = useState(false);
	const canMove = place >= 0;
	const drop = (event: DragEvent) => {
		event.preventDefault();
		setTarget(false);
		const from = Number(event.dataTransfer.getData("application/x-role"));
		if (from !== place) onMove(from, place);
	};

	return (
		<RecordRow
			className={isTarget ? styles.target : ""}
			draggable={canMove}
			onDragStart={(event) => event.dataTransfer.setData("application/x-role", String(place))}
			onDragOver={(event) => {
				if (!canMove || !event.dataTransfer.types.includes("application/x-role")) return;
				event.preventDefault();
				setTarget(true);
			}}
			onDragLeave={() => setTarget(false)}
			onDrop={drop}
			mark={canMove && <Grip />}
			title={
				<Link
					to="/roles/$id"
					params={{ id: role.id }}
					resetScroll={false}
					className={recordLink}
					draggable={false}
				>
					{role.name}
				</Link>
			}
			facts={
				role.isEveryone
					? "Everyone who can sign in"
					: count(role.memberCount, "person", "people")
			}
			actions={canMove && <MoveMenu role={role} place={place} last={last} onMove={onMove} />}
		/>
	);
}

function List() {
	const me = useMe();
	const roles = useQuery(trpc.roles.list.queryOptions());
	const reorder = useAction((roleIds: string[]) => client.roles.reorder.mutate({ roleIds }), {
		done: "Order saved.",
	});

	return (
		<Loaded query={roles} what="the roles">
			{(rows) => {
				const mine = myRank(me);
				const movable = may(me, "roles.manage")
					? rows.filter(({ position, isEveryone }) => position < mine && !isEveryone)
					: [];
				// Shown in the new order at once, and back in the old one if it is refused.
				const ids = reorder.isPending ? reorder.variables : movable.map(({ id }) => id);
				const shown = [
					...rows.filter((role) => !movable.includes(role) && !role.isEveryone),
					...ids.flatMap((id) => movable.find((role) => role.id === id) ?? []),
					...rows.filter(({ isEveryone }) => isEveryone),
				];

				return (
					<div className="stack">
						<p className="muted">
							You can only change roles below your own, and people whose roles are
							below yours.
						</p>
						<Problem error={reorder.error} />
						<Records label="Roles, highest first">
							{shown.map((role) => (
								<Row
									key={role.id}
									role={role}
									place={ids.indexOf(role.id)}
									last={ids.length - 1}
									onMove={(from, to) => reorder.mutate(moved(ids, from, to))}
								/>
							))}
						</Records>
					</div>
				);
			}}
		</Loaded>
	);
}

export function RolesPage() {
	const me = useMe();
	const isOpen = useMatchRoute()({ to: "/roles/$id" }) !== false;
	const [isNew, setNew] = useState(false);

	return (
		<Guard place="/roles">
			<Page
				title="Roles"
				action={
					may(me, "roles.manage") && (
						<Button kind="primary" onClick={() => setNew(true)}>
							New role
						</Button>
					)
				}
			>
				<Split list={<List />} detail={isOpen && <Outlet />} />
				{isNew && <NewRole onClose={() => setNew(false)} />}
			</Page>
		</Guard>
	);
}
