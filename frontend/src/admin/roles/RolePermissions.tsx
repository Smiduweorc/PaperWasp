import {
	canEditRole,
	EVERYONE_PERMISSIONS,
	type Permission,
	PROTECTED_PERMISSIONS,
} from "@paperwasp/backend/permissions";
import { useState } from "react";
import { client } from "../../shared/api/client";
import { count } from "../../shared/format";
import { matches, PERMISSION_GROUPS, PERMISSION_TEXT } from "../../shared/permissions";
import { may } from "../../shared/session/departments";
import { type Me, useMe } from "../../shared/session/session";
import { ActionDialog } from "../../shared/ui/ActionDialog";
import { Check, Group } from "../../shared/ui/Field";
import { SaveBar } from "../../shared/ui/SaveBar";
import { SearchBox } from "../../shared/ui/SearchBox";
import { isPending } from "../../shared/useAction";
import { useWaiting, WaitingNotice } from "../../shared/waiting";
import type { RoleRow } from "../people/rank";
import { holds } from "../places";

const canEdit = (me: Me, role: RoleRow) =>
	may(me, "roles.manage") &&
	canEditRole({ roles: me.roles.map((one) => ({ ...one, permissions: [] })) } as never, role);

export const whyLocked = (me: Me, role: RoleRow): string | undefined => {
	if (!may(me, "roles.manage")) return "You do not have permission to change roles.";
	if (canEdit(me, role)) return undefined;

	return me.roles.some(({ id }) => id === role.id)
		? "You have this role yourself, so someone else has to change it."
		: "You can only change roles below your own.";
};

function whyNot(me: Me, role: RoleRow, permission: Permission): string | undefined {
	if (role.isEveryone && !EVERYONE_PERMISSIONS.has(permission))
		return "This cannot be given to everyone.";
	if (!may(me, "administrator") && !holds(me, permission))
		return "You do not have this permission yourself.";

	return undefined;
}

const names = (permissions: readonly Permission[]) =>
	permissions.map((permission) => <li key={permission}>{PERMISSION_TEXT[permission].name}</li>);

interface SaveProps {
	role: RoleRow;
	chosen: readonly Permission[];
	added: readonly Permission[];
	removed: readonly Permission[];
	onDone: (result: unknown) => void;
	onClose: () => void;
}

function SavePermissions({ role, chosen, added, removed, onDone, onClose }: SaveProps) {
	return (
		<ActionDialog
			title={`Change the permissions of ${role.name}?`}
			action="Save permissions"
			asksReason
			run={(reason) =>
				client.roles.update.mutate({
					roleId: role.id,
					permissions: [...chosen],
					reason,
				})
			}
			done={(result) =>
				isPending(result)
					? "Sent for approval. You can find it under Approvals."
					: "Permissions saved."
			}
			onDone={onDone}
			onClose={onClose}
		>
			{added.length > 0 && (
				<div>
					<p className="strong">Added</p>
					<ul>{names(added)}</ul>
				</div>
			)}
			{removed.length > 0 && (
				<div>
					<p className="strong">Removed</p>
					<ul>{names(removed)}</ul>
				</div>
			)}
			<p>
				{role.isEveryone
					? "This applies to everyone who can sign in."
					: `This applies to ${count(role.memberCount, "person", "people")}.`}
			</p>
		</ActionDialog>
	);
}

interface CheckProps {
	permission: Permission;
	/** Why only this one cannot be changed. */
	reason: string | undefined;
	isLocked: boolean;
	checked: boolean;
	onChange: (has: boolean) => void;
}

function PermissionCheck({ permission, reason, isLocked, checked, onChange }: CheckProps) {
	const { name, about } = PERMISSION_TEXT[permission];

	return (
		<Check
			label={name}
			hint={
				<>
					{about}
					{PROTECTED_PERMISSIONS.has(permission) && (
						<strong>
							{" "}
							Protected: people have to enter an email code and an authenticator code
							to use it.
						</strong>
					)}
					{reason && ` ${reason}`}
				</>
			}
			disabled={isLocked || reason !== undefined}
			checked={checked}
			onChange={({ target }) => onChange(target.checked)}
		/>
	);
}

export function RolePermissions({ role }: { role: RoleRow }) {
	const me = useMe();
	const [chosen, setChosen] = useState<readonly Permission[]>(role.permissions);
	const [search, setSearch] = useState<string>();
	const [isSaving, setSaving] = useState(false);
	const [waiting, noteWaiting] = useWaiting("role.update", ({ roleId }) => roleId === role.id);
	const locked = whyLocked(me, role);
	const isLocked = locked !== undefined || waiting.length > 0;
	const added = chosen.filter((one) => !role.permissions.includes(one));
	const removed = role.permissions.filter((one) => !chosen.includes(one));
	const groups = PERMISSION_GROUPS.map((group) => ({
		...group,
		permissions: group.permissions.filter((one) => matches(one, search ?? "")),
	})).filter(({ permissions }) => permissions.length > 0);

	return (
		<div className="stack">
			<WaitingNotice requests={waiting} />
			{locked && <p>{locked}</p>}
			<SearchBox label="Find a permission" value={search} onSearch={setSearch} />
			{groups.length === 0 && <p role="status">No permission matches.</p>}
			{groups.map(({ name, permissions }) => (
				<Group key={name} legend={name}>
					{permissions.map((permission) => (
						<PermissionCheck
							key={permission}
							permission={permission}
							reason={isLocked ? undefined : whyNot(me, role, permission)}
							isLocked={isLocked}
							checked={chosen.includes(permission)}
							onChange={(has) =>
								setChosen(
									has
										? [...chosen, permission]
										: chosen.filter((one) => one !== permission),
								)
							}
						/>
					))}
				</Group>
			))}
			<SaveBar
				changes={added.length + removed.length}
				onSave={() => setSaving(true)}
				onUndo={() => setChosen(role.permissions)}
			/>
			{isSaving && (
				<SavePermissions
					role={role}
					chosen={chosen}
					added={added}
					removed={removed}
					onDone={(result) => {
						if (!isPending(result)) return;
						noteWaiting(result, { roleId: role.id });
						setChosen(role.permissions);
					}}
					onClose={() => setSaving(false)}
				/>
			)}
		</div>
	);
}
