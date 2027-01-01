import { PROTECTED_PERMISSIONS } from "@paperwasp/backend/permissions";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { client, trpc } from "../../shared/api/client";
import { formatList } from "../../shared/format";
import { permissionName } from "../../shared/permissions";
import { may } from "../../shared/session/departments";
import { type Me, useMe } from "../../shared/session/session";
import { ActionDialog } from "../../shared/ui/ActionDialog";
import { Check } from "../../shared/ui/Field";
import { SaveBar } from "../../shared/ui/SaveBar";
import { Loaded, Notice } from "../../shared/ui/States";
import { isPending } from "../../shared/useAction";
import { useWaiting, WaitingNotice } from "../../shared/waiting";
import { APPROVAL_NOTES, isProtected, type SecondPerson, useSecondPerson } from "../secondPerson";
import styles from "./PersonRoles.module.css";
import { outranks, type Person, type RoleRow, whyNotGrantable } from "./rank";

const NAMED_MAX = 3;

/** "Convert files, See usage and 4 more". */
function summary({ permissions }: RoleRow): string {
	if (permissions.includes("administrator"))
		return "Can do everything: people, roles, departments and settings.";
	if (permissions.length === 0) return "No permissions yet.";

	const names = permissions.slice(0, NAMED_MAX).map(permissionName);
	const more = permissions.length - names.length;

	return `${formatList(more > 0 ? [...names, `${more} more`] : names)}.`;
}

function RoleRowCheck({
	role,
	checked,
	whyNot,
	secondPerson,
	onChange,
}: {
	role: RoleRow;
	checked: boolean;
	whyNot: string | undefined;
	secondPerson: SecondPerson;
	onChange: (has: boolean) => void;
}) {
	return (
		<li className={styles.role}>
			<Check
				label={role.name}
				hint={
					<>
						{summary(role)}
						{whyNot && ` ${whyNot}`}
						{isProtected(role) && whyNot === undefined && (
							<strong>
								{" "}
								Has protected permissions. {APPROVAL_NOTES[secondPerson]}
							</strong>
						)}
					</>
				}
				checked={checked}
				disabled={whyNot !== undefined}
				onChange={({ target }) => onChange(target.checked)}
			/>
			<Link
				to="/roles/$id"
				params={{ id: role.id }}
				aria-label={`See permissions of ${role.name}`}
			>
				See permissions
			</Link>
		</li>
	);
}

/** Why none of the roles can be changed, or undefined when it depends on the role. */
function whyNobody(me: Me, person: Person, roles: readonly RoleRow[]): string | undefined {
	if (!may(me, "roles.manage")) return "You do not have permission to change roles.";
	if (person.id === me.id) return "You cannot change your own roles.";

	return outranks(me, person, roles)
		? undefined
		: "You can only change people whose roles are all below your own.";
}

interface SaveRolesProps {
	person: Person;
	chosen: readonly string[];
	given: readonly RoleRow[];
	taken: readonly RoleRow[];
	secondPerson: SecondPerson;
	onDone: (result: unknown) => void;
	onClose: () => void;
}

const namesOf = (roles: readonly RoleRow[]) => formatList(roles.map(({ name }) => name));

/** "Gets Auditor. Loses API user." */
const changesOf = (given: readonly RoleRow[], taken: readonly RoleRow[]) =>
	[given.length > 0 && `Gets ${namesOf(given)}.`, taken.length > 0 && `Loses ${namesOf(taken)}.`]
		.filter(Boolean)
		.join(" ");

/** Why a role needs a second look: what it lets a person do. */
function ProtectedRoles({ given }: { given: readonly RoleRow[] }) {
	return given.filter(isProtected).map(({ id, name, permissions }) => (
		<Notice key={id} tone="care">
			<p>
				<strong>{name}</strong>{" "}
				{permissions.includes("administrator")
					? "gives control over every person, department and setting."
					: `has protected permissions: ${formatList(
							permissions
								.filter((one) => PROTECTED_PERMISSIONS.has(one))
								.map(permissionName),
						)}.`}
			</p>
		</Notice>
	));
}

function SaveRoles({
	person,
	chosen,
	given,
	taken,
	secondPerson,
	onDone,
	onClose,
}: SaveRolesProps) {
	const strong = given.filter(isProtected);
	const waits = secondPerson !== "never" && [...given, ...taken].some(isProtected);

	return (
		<ActionDialog
			title={`Change the roles of ${person.name}?`}
			action={
				waits && secondPerson === "always"
					? "Ask for approval"
					: strong.length > 0
						? `Give ${namesOf(strong)}`
						: "Save changes"
			}
			asksReason
			run={(reason) =>
				client.people.setRoles.mutate({
					userId: person.id,
					roleIds: [...chosen],
					reason,
				})
			}
			done={(result) =>
				isPending(result)
					? "Sent for approval. You can find it under Approvals."
					: "Roles saved."
			}
			onDone={onDone}
			onClose={onClose}
		>
			<p className="strong">{changesOf(given, taken)}</p>
			<ProtectedRoles given={given} />
			{waits && (
				<p>
					{secondPerson === "always"
						? "Nothing changes until a second person approves this."
						: "A second person may have to approve this first."}
				</p>
			)}
			<p>Changing roles signs them out everywhere. They can sign in again at once.</p>
		</ActionDialog>
	);
}

interface ChecksProps {
	roles: readonly RoleRow[];
	chosen: readonly string[];
	isLocked: boolean;
	secondPerson: SecondPerson;
	onChange: (chosen: string[]) => void;
}

function RoleChecks({ roles, chosen, isLocked, secondPerson, onChange }: ChecksProps) {
	const me = useMe();

	return (
		<ul className={styles.roles}>
			{roles.map((role) => (
				<RoleRowCheck
					key={role.id}
					role={role}
					checked={chosen.includes(role.id)}
					whyNot={isLocked ? "" : whyNotGrantable(me, role)}
					secondPerson={secondPerson}
					onChange={(has) =>
						onChange(has ? [...chosen, role.id] : chosen.filter((id) => id !== role.id))
					}
				/>
			))}
		</ul>
	);
}

export function PersonRoles({ person }: { person: Person }) {
	const me = useMe();
	const roles = useQuery(trpc.roles.list.queryOptions());
	const saved = person.roles.map(({ id }) => id);
	const [chosen, setChosen] = useState<readonly string[]>(saved);
	const [isSaving, setSaving] = useState(false);
	const secondPerson = useSecondPerson(roles.data ?? []);
	const [waiting, noteWaiting] = useWaiting(
		"person.set_roles",
		({ userId }) => userId === person.id,
	);
	const having = (ids: readonly string[], not: readonly string[]) =>
		(roles.data ?? []).filter(({ id }) => ids.includes(id) && !not.includes(id));
	const given = having(chosen, saved);
	const taken = having(saved, chosen);

	return (
		<Loaded query={roles} what="the roles">
			{(rows) => {
				const general = whyNobody(me, person, rows);

				return (
					<div className="stack">
						<WaitingNotice requests={waiting} />
						{general && <p>{general}</p>}
						<RoleChecks
							roles={rows.filter(({ isEveryone }) => !isEveryone)}
							chosen={chosen}
							isLocked={general !== undefined || waiting.length > 0}
							secondPerson={secondPerson}
							onChange={setChosen}
						/>
						<SaveBar
							changes={given.length + taken.length}
							summary={changesOf(given, taken)}
							onSave={() => setSaving(true)}
							onUndo={() => setChosen(saved)}
						/>
						{isSaving && (
							<SaveRoles
								person={person}
								chosen={chosen}
								given={given}
								taken={taken}
								secondPerson={secondPerson}
								onDone={(result) => {
									if (!isPending(result)) return;
									noteWaiting(result, { userId: person.id });
									setChosen(saved);
								}}
								onClose={() => setSaving(false)}
							/>
						)}
					</div>
				);
			}}
		</Loaded>
	);
}
