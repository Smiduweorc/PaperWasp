import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { inferOutput } from "@trpc/tanstack-react-query";
import { Fragment, useState } from "react";
import { client, trpc } from "../../shared/api/client";
import type { KeySettings } from "../../shared/keys/KeyDialogs";
import { KeyRecords } from "../../shared/keys/KeyRecords";
import { permissionName } from "../../shared/permissions";
import { ActionDialog } from "../../shared/ui/ActionDialog";
import { Button } from "../../shared/ui/Button";
import { Check } from "../../shared/ui/Field";
import { Loaded } from "../../shared/ui/States";
import { DepartmentName } from "../names";
import type { Person, RoleRow } from "./rank";

type Keys = inferOutput<typeof trpc.apiKeys.ofPerson>;

const RoleLinks = ({ roles }: { roles: readonly RoleRow[] }) =>
	roles.map(({ id, name }, index) => (
		<Fragment key={id}>
			{index > 0 && ", "}
			<Link to="/roles/$id" params={{ id }}>
				{name}
			</Link>
		</Fragment>
	));

/** Whether this person can make keys, and which roles decide it. */
function Standing({ keys: { allowedByRoles, blocked }, person }: { keys: Keys; person: Person }) {
	const roles = useQuery(trpc.roles.list.queryOptions());
	const allowing = (roles.data ?? []).filter(({ permissions }) =>
		permissions.some((one) => one === "account.api_keys" || one === "administrator"),
	);
	// Nobody should become an administrator to get an API key.
	const suggested = allowing.filter(({ permissions }) => !permissions.includes("administrator"));
	const own = allowing.filter(
		({ id, isEveryone }) => isEveryone || person.roles.some((role) => role.id === id),
	);

	if (blocked)
		return (
			<p>
				API keys are blocked: an administrator does not let this person create or replace
				them.
			</p>
		);
	if (allowedByRoles)
		return (
			<p>
				Can create and replace API keys.{" "}
				{own.length > 0 && (
					<>
						Allowed by: <RoleLinks roles={own} />
					</>
				)}
			</p>
		);

	return (
		<p>
			Cannot create API keys. For that they need a role with the permission "
			{permissionName("account.api_keys")}"
			{suggested.length > 0 ? (
				<>
					: <RoleLinks roles={suggested} />
				</>
			) : (
				<>
					. No role has it yet. <Link to="/roles">Go to the roles</Link>
				</>
			)}
		</p>
	);
}

function BlockDialog({
	person,
	blocked,
	onClose,
}: {
	person: Person;
	blocked: boolean;
	onClose: () => void;
}) {
	const [revokeExisting, setRevoke] = useState(false);

	return (
		<ActionDialog
			title={
				blocked
					? `Block API keys for ${person.name}?`
					: `Allow API keys for ${person.name} again?`
			}
			action={blocked ? "Block API keys" : "Allow API keys"}
			isDangerous={blocked}
			asksReason
			run={(reason) =>
				client.apiKeys.block.mutate({ userId: person.id, blocked, revokeExisting, reason })
			}
			onClose={onClose}
		>
			{blocked && (
				<>
					<p>They will not be able to create new keys or replace old ones.</p>
					<Check
						label="Also revoke the keys they have now"
						hint="Programs that use them stop working at once."
						checked={revokeExisting}
						onChange={({ target }) => setRevoke(target.checked)}
					/>
				</>
			)}
		</ActionDialog>
	);
}

export function PersonKeys({ person, mayChange }: { person: Person; mayChange: boolean }) {
	const [isAsking, setAsking] = useState(false);
	const query = useQuery(trpc.apiKeys.ofPerson.queryOptions({ userId: person.id }));

	return (
		<Loaded query={query} what="the API keys">
			{(data) => (
				<div className="stack">
					<div className="row">
						<Standing keys={data} person={person} />
						{mayChange && (
							<Button onClick={() => setAsking(true)}>
								{data.blocked ? "Allow API keys" : "Block API keys"}
							</Button>
						)}
					</div>
					{data.keys.length === 0 ? (
						<p className="muted">No API keys.</p>
					) : (
						<>
							<KeyRecords
								keys={data.keys}
								mayReplace={false}
								// Somebody else's key can only lose permissions.
								offeredFor={(apiKey) => (apiKey as KeySettings).permissions}
								placeOf={({ departmentId }) => <DepartmentName id={departmentId} />}
							/>
							<p className="muted small">
								Only this person can replace a key. Anyone who sees a key can use
								their account.
							</p>
						</>
					)}
					{isAsking && (
						<BlockDialog
							person={person}
							blocked={!data.blocked}
							onClose={() => setAsking(false)}
						/>
					)}
				</div>
			)}
		</Loaded>
	);
}
