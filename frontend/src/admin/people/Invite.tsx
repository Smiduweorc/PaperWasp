import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { inferOutput } from "@trpc/tanstack-react-query";
import { useState } from "react";
import { client, trpc } from "../../shared/api/client";
import { describeError } from "../../shared/api/errors";
import { formatList } from "../../shared/format";
import { may, mayHere, useDepartmentNames } from "../../shared/session/departments";
import { useMe } from "../../shared/session/session";
import { ActionDialog } from "../../shared/ui/ActionDialog";
import { Button, buttonClass } from "../../shared/ui/Button";
import { Dialog, DialogActions } from "../../shared/ui/Dialog";
import { Check, Group, SelectField, TextField } from "../../shared/ui/Field";
import { Notice } from "../../shared/ui/States";
import { isPending } from "../../shared/useAction";
import { mayOpen } from "../places";
import { type RoleRow, whyNotGrantable } from "./rank";

/** Offered where a search for a person finds no account. */
export function InviteInstead({ search, into }: { search: string; into?: string }) {
	const me = useMe();
	if (!may(me, "people.invite") || !mayOpen(me, "/people"))
		return <p>Ask an administrator to invite them.</p>;

	return (
		<p>
			<Link to="/people" search={{ invite: search, into }} className={buttonClass()}>
				Invite {search.includes("@") ? search : "a new person"}
			</Link>
		</p>
	);
}

interface Wanted {
	name: string;
	email: string;
	department: { id: string; name: string } | undefined;
	roles: readonly { id: string; name: string }[];
	reason: string;
}
type Step = { state: "done" | "failed"; text: string } | { state: "waits"; approvalId: string };
export interface Invited {
	person: { id: string; name: string };
	steps: Step[];
}

/** One after the other. The invitation stays when a later step fails, so that is said. */
async function invite({ name, email, department, roles, reason }: Wanted): Promise<Invited> {
	const person = await client.people.invite.mutate({ email, name });
	const steps: Step[] = [];

	if (department) {
		const { id: departmentId, name: place } = department;
		await client.departments.setMember
			.mutate({ departmentId, userId: person.id, member: true })
			.then(() => steps.push({ state: "done", text: `Is a member of ${place}.` }))
			.catch((error: unknown) =>
				steps.push({
					state: "failed",
					text: `Was not added to ${place}. ${describeError(error)}`,
				}),
			);
	}
	if (roles.length > 0) {
		const names = formatList(roles.map((role) => role.name));
		await client.people.setRoles
			.mutate({ userId: person.id, roleIds: roles.map(({ id }) => id), reason })
			.then((result) =>
				steps.push(
					isPending(result)
						? { state: "waits", approvalId: result.approvalId }
						: { state: "done", text: `Has ${names}.` },
				),
			)
			.catch((error: unknown) =>
				steps.push({
					state: "failed",
					text: `Was not given ${names}. ${describeError(error)}`,
				}),
			);
	}

	return { person: { id: person.id, name }, steps };
}

export const wentWell = ({ steps }: Invited): boolean =>
	steps.every(({ state }) => state === "done");

export function InviteOutcome({ invited, onClose }: { invited: Invited; onClose: () => void }) {
	const { person, steps } = invited;

	return (
		<Dialog title={`${person.name} is invited`} onClose={onClose}>
			<p>They can sign in with their email address. Not everything else is done:</p>
			{steps.map((step) =>
				step.state === "waits" ? (
					<Notice key="waits" tone="care">
						<p>
							The roles are waiting for approval.{" "}
							<Link to="/approvals/$id" params={{ id: step.approvalId }}>
								Open the request
							</Link>
						</p>
					</Notice>
				) : (
					<Notice key={step.text} tone={step.state === "done" ? "good" : "bad"}>
						<p>{step.text}</p>
					</Notice>
				),
			)}
			<DialogActions>
				<Button kind="primary" onClick={onClose}>
					Go to {person.name}
				</Button>
			</DialogActions>
		</Dialog>
	);
}

type Department = inferOutput<typeof trpc.departments.list>[number];

/** Only what this person may do is offered. */
function useOffers(): { departments: Department[]; roles: RoleRow[] } {
	const me = useMe();
	const { list } = useDepartmentNames();
	const roles = useQuery(trpc.roles.list.queryOptions());
	const mayAdd = (id: string) =>
		may(me, "administrator") ||
		may(me, "department.members") ||
		mayHere(me, "department.members", id);

	return {
		departments: list.filter(({ id }) => mayAdd(id)),
		roles: may(me, "roles.manage")
			? (roles.data ?? []).filter(
					(role) => !role.isEveryone && whyNotGrantable(me, role) === undefined,
				)
			: [],
	};
}

interface ChoicesProps {
	roles: readonly RoleRow[];
	chosen: readonly string[];
	onChange: (chosen: string[]) => void;
}

const RoleChoices = ({ roles, chosen, onChange }: ChoicesProps) => (
	<Group legend="Roles (optional)">
		{roles.map(({ id, name }) => (
			<Check
				key={id}
				label={name}
				checked={chosen.includes(id)}
				onChange={({ target }) =>
					onChange(target.checked ? [...chosen, id] : chosen.filter((one) => one !== id))
				}
			/>
		))}
	</Group>
);

interface Props {
	/** What was searched for before: a name or an email address. */
	search: string | undefined;
	into: string | undefined;
	onInvited: (invited: Invited) => void;
	onClose: () => void;
}

export function Invite({ search = "", into, onInvited, onClose }: Props) {
	const isEmail = search.includes("@");
	const [email, setEmail] = useState(isEmail ? search : "");
	const [name, setName] = useState(isEmail ? "" : search);
	const [departmentId, setDepartment] = useState(into ?? "");
	const [chosen, setChosen] = useState<readonly string[]>([]);
	const { departments, roles } = useOffers();

	return (
		<ActionDialog
			title="Invite a person"
			action="Invite"
			asksReason={chosen.length > 0}
			done={(invited) =>
				wentWell(invited)
					? `${name.trim()} can now sign in with their email address.`
					: undefined
			}
			run={(reason) =>
				invite({
					email: email.trim(),
					name: name.trim(),
					department: departments.find(({ id }) => id === departmentId),
					roles: roles.filter(({ id }) => chosen.includes(id)),
					reason,
				})
			}
			onDone={onInvited}
			onClose={onClose}
		>
			<TextField
				label="Name"
				required
				maxLength={100}
				autoComplete="off"
				value={name}
				onChange={({ target }) => setName(target.value)}
			/>
			<TextField
				label="Work email"
				type="email"
				required
				maxLength={254}
				autoComplete="off"
				value={email}
				onChange={({ target }) => setEmail(target.value)}
			/>
			{departments.length > 0 && (
				<SelectField
					label="Department (optional)"
					hint="They can convert files once they are in a department."
					value={departmentId}
					onChange={({ target }) => setDepartment(target.value)}
				>
					<option value="">None yet</option>
					{departments.map(({ id, name }) => (
						<option key={id} value={id}>
							{name}
						</option>
					))}
				</SelectField>
			)}
			{roles.length > 0 && <RoleChoices roles={roles} chosen={chosen} onChange={setChosen} />}
		</ActionDialog>
	);
}
