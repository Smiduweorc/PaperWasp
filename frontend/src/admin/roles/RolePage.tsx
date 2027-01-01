import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { client, trpc } from "../../shared/api/client";
import { count } from "../../shared/format";
import { useMe } from "../../shared/session/session";
import { ActionDialog } from "../../shared/ui/ActionDialog";
import { TextField } from "../../shared/ui/Field";
import { Menu, MenuItem } from "../../shared/ui/Menu";
import { Tabs } from "../../shared/ui/Page";
import { Detail } from "../../shared/ui/Split";
import { Loaded } from "../../shared/ui/States";
import { isPending } from "../../shared/useAction";
import type { RoleRow } from "../people/rank";
import { RoleMembers } from "./RoleMembers";
import { RolePermissions, whyLocked } from "./RolePermissions";

function RoleMenu({ role }: { role: RoleRow }) {
	const [open, setOpen] = useState<"rename" | "delete" | null>(null);
	const [name, setName] = useState(role.name);
	const navigate = useNavigate();
	const close = () => setOpen(null);

	return (
		<>
			<Menu label={`More for ${role.name}`}>
				<MenuItem onClick={() => setOpen("rename")}>Rename</MenuItem>
				<MenuItem danger onClick={() => setOpen("delete")}>
					Delete
				</MenuItem>
			</Menu>
			{open === "rename" && (
				<ActionDialog
					title={`Rename ${role.name}`}
					action="Rename"
					asksReason
					run={(reason) =>
						client.roles.update.mutate({ roleId: role.id, name: name.trim(), reason })
					}
					done={(result) =>
						isPending(result)
							? "Sent for approval. You can find it under Approvals."
							: "Role renamed."
					}
					onClose={close}
				>
					<TextField
						label="Name"
						required
						maxLength={100}
						value={name}
						onChange={({ target }) => setName(target.value)}
					/>
				</ActionDialog>
			)}
			{open === "delete" && (
				<ActionDialog
					title={`Delete ${role.name}?`}
					action="Delete role"
					isDangerous
					done="Role deleted."
					run={() => client.roles.delete.mutate({ roleId: role.id })}
					onDone={() => navigate({ to: "/roles" })}
					onClose={close}
				>
					<p>
						{count(role.memberCount, "person loses", "people lose")} what it allows, and
						its rules in departments are deleted. It cannot be undone.
					</p>
				</ActionDialog>
			)}
		</>
	);
}

function Opened({ role }: { role: RoleRow }) {
	const me = useMe();
	const { tab } = useSearch({ from: "/app/roles/$id" });
	const current = tab === "members" && !role.isEveryone ? "members" : "permissions";
	const isLocked = whyLocked(me, role) !== undefined;

	return (
		<>
			{role.isEveryone ? (
				<p>Everyone who can sign in has these permissions.</p>
			) : (
				<Tabs label={role.name}>
					{(["permissions", "members"] as const).map((one) => (
						<Link
							key={one}
							to="/roles/$id"
							params={{ id: role.id }}
							search={{ tab: one }}
							resetScroll={false}
							activeProps={{ "aria-current": undefined }}
							{...(one === current && { "aria-current": "page" as const })}
						>
							{one === "permissions"
								? "Permissions"
								: `Members (${role.memberCount})`}
						</Link>
					))}
				</Tabs>
			)}
			{current === "permissions" ? (
				<RolePermissions key={role.permissions.join()} role={role} />
			) : (
				<RoleMembers role={role} isLocked={isLocked} />
			)}
		</>
	);
}

export function RolePage() {
	const { id } = useParams({ from: "/app/roles/$id" });
	const me = useMe();
	const roles = useQuery(trpc.roles.list.queryOptions());
	const role = roles.data?.find((one) => one.id === id);

	return (
		<Detail
			key={id}
			title={role?.name ?? "Role"}
			back={
				<Link to="/roles" resetScroll={false}>
					All roles
				</Link>
			}
			actions={role && !role.isEveryone && !whyLocked(me, role) && <RoleMenu role={role} />}
		>
			<Loaded query={roles} what="the role">
				{() =>
					role ? (
						<Opened role={role} />
					) : (
						<p>This role does not exist. It may have been deleted.</p>
					)
				}
			</Loaded>
		</Detail>
	);
}
