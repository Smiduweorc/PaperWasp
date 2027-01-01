import type { Permission } from "@paperwasp/backend/permissions";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams, useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { client, trpc } from "../../shared/api/client";
import { may } from "../../shared/session/departments";
import { useMe } from "../../shared/session/session";
import { ActionDialog } from "../../shared/ui/ActionDialog";
import { buttonClass } from "../../shared/ui/Button";
import { TextField } from "../../shared/ui/Field";
import { Menu, MenuItem } from "../../shared/ui/Menu";
import { Tabs } from "../../shared/ui/Page";
import { PlaceIcon } from "../../shared/ui/PlaceIcon";
import { Detail } from "../../shared/ui/Split";
import { Loaded, Notice } from "../../shared/ui/States";
import { Time } from "../../shared/ui/Time";
import { Usage, UsageFilters } from "../../shared/usage/Usage";
import { isPending } from "../../shared/useAction";
import type { PERSON_TABS } from "../filters";
import { holds, mayOpen } from "../places";
import { PersonDepartments } from "./PersonDepartments";
import { PersonKeys } from "./PersonKeys";
import { PersonRoles } from "./PersonRoles";
import { outranks, type Person } from "./rank";

const saidOf = (done: string) => (result: unknown) =>
	isPending(result) ? "Sent for approval. You can find it under Approvals." : done;

type Tab = (typeof PERSON_TABS)[number];
type Open = "edit" | "disable" | "enable" | "sessions" | "authenticator" | null;

const TABS: { tab: Tab; name: string; needs: Permission }[] = [
	{ tab: "roles", name: "Roles", needs: "people.view" },
	{ tab: "departments", name: "Departments", needs: "people.view" },
	{ tab: "keys", name: "API keys", needs: "api_keys.manage" },
	{ tab: "usage", name: "Usage", needs: "usage.view" },
];

const ACTS = {
	disable: {
		title: (name: string) => `Disable ${name}?`,
		action: "Disable",
		about: "They are signed out at once and cannot sign in until you enable them again. Their files are kept until they expire.",
		done: (name: string) => `${name} is disabled and signed out.`,
		run: client.people.disable.mutate,
	},
	enable: {
		title: (name: string) => `Enable ${name} again?`,
		action: "Enable",
		about: "They can sign in again, with the roles and departments they had.",
		done: (name: string) => `${name} can sign in again.`,
		run: client.people.enable.mutate,
	},
	sessions: {
		title: (name: string) => `Sign ${name} out everywhere?`,
		action: "Sign out",
		about: "They can sign in again at once.",
		done: (name: string) => `${name} is signed out everywhere.`,
		run: client.people.endSessions.mutate,
	},
	authenticator: {
		title: (name: string) => `Reset the authenticator of ${name}?`,
		action: "Reset authenticator",
		about: "They are signed out and can sign in with an email code. Make sure the request really comes from them. If they have protected permissions, a second person has to approve it.",
		done: (name: string) => `The authenticator of ${name} is reset.`,
		run: client.people.resetAuthenticator.mutate,
	},
} as const;

function EditDialog({ person, onClose }: { person: Person; onClose: () => void }) {
	const [name, setName] = useState(person.name);
	const [email, setEmail] = useState(person.email);

	return (
		<ActionDialog
			title={`Edit ${person.name}`}
			action="Save"
			asksReason
			done={saidOf("Saved.")}
			run={(reason) =>
				client.people.edit.mutate({
					userId: person.id,
					...(name.trim() !== person.name && { name: name.trim() }),
					...(email.trim() !== person.email && { email: email.trim() }),
					reason,
				})
			}
			onClose={onClose}
		>
			<TextField
				label="Name"
				required
				maxLength={100}
				value={name}
				onChange={({ target }) => setName(target.value)}
			/>
			<TextField
				label="Work email"
				hint="Sign-in codes go to this address. Changing it may need a second person's approval."
				type="email"
				required
				maxLength={254}
				value={email}
				onChange={({ target }) => setEmail(target.value)}
			/>
		</ActionDialog>
	);
}

function PersonMenu({ person }: { person: Person }) {
	const me = useMe();
	const [open, setOpen] = useState<Open>(null);
	const close = () => setOpen(null);
	const [mayEdit, mayDisable] = [may(me, "people.edit"), may(me, "people.disable")];
	const act = open && open !== "edit" ? ACTS[open] : undefined;

	if (!mayEdit && !mayDisable) return null;

	return (
		<>
			<Menu label={`More for ${person.name}`}>
				{mayEdit && <MenuItem onClick={() => setOpen("edit")}>Edit name or email</MenuItem>}
				{mayDisable && (
					<MenuItem onClick={() => setOpen("sessions")}>Sign out everywhere</MenuItem>
				)}
				{mayEdit && (
					<MenuItem onClick={() => setOpen("authenticator")}>
						Reset authenticator
					</MenuItem>
				)}
				{mayDisable &&
					(person.disabledAt ? (
						<MenuItem onClick={() => setOpen("enable")}>Enable</MenuItem>
					) : (
						<MenuItem danger onClick={() => setOpen("disable")}>
							Disable
						</MenuItem>
					))}
			</Menu>
			{open === "edit" && <EditDialog person={person} onClose={close} />}
			{act && (
				<ActionDialog
					title={act.title(person.name)}
					action={act.action}
					isDangerous={open !== "enable"}
					asksReason
					done={saidOf(act.done(person.name))}
					run={(reason) => act.run({ userId: person.id, reason })}
					onClose={close}
				>
					<p>{act.about}</p>
				</ActionDialog>
			)}
		</>
	);
}

function Opened({ person }: { person: Person }) {
	const me = useMe();
	const { id } = person;
	const search = useSearch({ from: "/app/people/$id" });
	const roles = useQuery(trpc.roles.list.queryOptions());
	const tabs = TABS.filter(({ needs }) => may(me, needs));
	const current = tabs.find(({ tab }) => tab === search.tab)?.tab ?? "roles";
	const mayChange = roles.data !== undefined && outranks(me, person, roles.data);

	return (
		<>
			{person.disabledAt && (
				<Notice tone="care">
					<p>
						Disabled <Time at={person.disabledAt} />. They cannot sign in.
					</p>
				</Notice>
			)}
			<p>{person.email}</p>
			<nav className="row" aria-label={`Lists about ${person.name}`}>
				{mayOpen(me, "/conversions") && (
					<Link to="/conversions" search={{ about: id }} className={buttonClass()}>
						<PlaceIcon name="conversions" />
						Conversions
					</Link>
				)}
				{holds(me, "audit.view_all") && (
					<>
						<Link to="/audit" search={{ actor: id }} className={buttonClass()}>
							<PlaceIcon name="audit" />
							Activity
						</Link>
						<Link to="/audit" search={{ target: id }} className={buttonClass()}>
							<PlaceIcon name="account" />
							Profile history
						</Link>
					</>
				)}
			</nav>
			<Tabs label={person.name}>
				{tabs.map(({ tab, name }) => (
					<Link
						key={tab}
						to="/people/$id"
						params={{ id }}
						search={({ search: text, after }) => ({ search: text, after, tab })}
						state
						resetScroll={false}
						activeProps={{ "aria-current": undefined }}
						{...(tab === current && { "aria-current": "page" as const })}
					>
						{name}
					</Link>
				))}
			</Tabs>
			{current === "roles" && (
				<PersonRoles key={JSON.stringify(person.roles)} person={person} />
			)}
			{current === "departments" && <PersonDepartments person={person} />}
			{current === "keys" && <PersonKeys person={person} mayChange={mayChange} />}
			{current === "usage" && (
				<div className="stack-wide">
					<UsageFilters search={search} />
					<Usage search={search} callerId={id} />
				</div>
			)}
		</>
	);
}

export function PersonPage() {
	const { id } = useParams({ from: "/app/people/$id" });
	const me = useMe();
	const person = useQuery(trpc.people.byId.queryOptions({ userId: id }));
	const roles = useQuery(trpc.roles.list.queryOptions());
	const mayAct = person.data && roles.data && outranks(me, person.data, roles.data);

	return (
		<Detail
			key={id}
			title={person.data?.name ?? "Person"}
			back={
				<Link
					to="/people"
					search={({ search, after }) => ({ search, after })}
					state
					resetScroll={false}
				>
					All people
				</Link>
			}
			actions={mayAct && person.data && <PersonMenu person={person.data} />}
		>
			<Loaded query={person} what="the person">
				{(data) => <Opened person={data} />}
			</Loaded>
		</Detail>
	);
}
