import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import { client, trpc } from "../../shared/api/client";
import { count } from "../../shared/format";
import { ActionDialog } from "../../shared/ui/ActionDialog";
import { Button } from "../../shared/ui/Button";
import { Check } from "../../shared/ui/Field";
import { pageLimit, pageSize, usePager, useSetSearch } from "../../shared/ui/listSearch";
import { PagedRecords } from "../../shared/ui/PagedRecords";
import { RecordRow } from "../../shared/ui/Records";
import { SearchBox } from "../../shared/ui/SearchBox";
import { Empty, Loaded } from "../../shared/ui/States";
import { isPending } from "../../shared/useAction";
import { PersonName } from "../names";
import { InviteInstead } from "../people/Invite";
import type { RoleRow } from "../people/rank";

/** The most people one change can hold. */
const AT_ONCE_MAX = 100;
const FOUND_MAX = 8;
const SIGNS_OUT = "Changing roles signs them out everywhere. They can sign in again at once.";

interface Chosen {
	id: string;
	name: string;
}

const toggle = (list: readonly Chosen[], { id, name }: Chosen): Chosen[] =>
	list.some((one) => one.id === id)
		? list.filter((one) => one.id !== id)
		: [...list, { id, name }];

const answer = (done: string) => (result: unknown) =>
	isPending(result) ? "Sent for approval. You can find it under Approvals." : done;

function AddPeople({ role, onClose }: { role: RoleRow; onClose: () => void }) {
	const [search, setSearch] = useState<string>();
	const [chosen, setChosen] = useState<readonly Chosen[]>([]);
	const people = useQuery(
		trpc.people.list.queryOptions(
			{ limit: FOUND_MAX, ...(search && { search }) },
			{ placeholderData: keepPreviousData },
		),
	);
	const has = (id: string) => chosen.some((one) => one.id === id);

	return (
		<ActionDialog
			title={`Give ${role.name} to people`}
			action={chosen.length > 0 ? `Add ${count(chosen.length, "person", "people")}` : "Add"}
			asksReason
			done={answer(`${count(chosen.length, "person has", "people have")} the role now.`)}
			run={async (reason) => {
				if (chosen.length === 0) throw new Error("Choose at least one person.");

				return client.roles.changeMembers.mutate({
					roleId: role.id,
					add: chosen.map(({ id }) => id),
					remove: [],
					reason,
				});
			}}
			onClose={onClose}
		>
			<SearchBox label="Name or email" value={search} onSearch={setSearch} />
			<Loaded query={people} what="people">
				{(rows) => (
					<div>
						{rows.length === 0 && (
							<div role="status" className="stack-tight">
								<p>No one found. They may not have an account yet.</p>
								<InviteInstead search={search ?? ""} />
							</div>
						)}
						{rows.map((person) => {
							const isIn = person.roles.some(({ id }) => id === role.id);

							return (
								<Check
									key={person.id}
									label={person.name}
									hint={
										isIn
											? `${person.email}. Already has the role.`
											: person.email
									}
									disabled={
										isIn || (!has(person.id) && chosen.length >= AT_ONCE_MAX)
									}
									checked={isIn || has(person.id)}
									onChange={() => setChosen(toggle(chosen, person))}
								/>
							);
						})}
						{rows.length === FOUND_MAX && (
							<p className="muted small">Search to find more people.</p>
						)}
					</div>
				)}
			</Loaded>
			{chosen.length > 0 && <p>Chosen: {chosen.map(({ name }) => name).join(", ")}</p>}
			<p>{SIGNS_OUT}</p>
		</ActionDialog>
	);
}

interface RemoveProps {
	role: RoleRow;
	chosen: readonly Chosen[];
	onDone: () => void;
	onClose: () => void;
}

function RemovePeople({ role, chosen, onDone, onClose }: RemoveProps) {
	return (
		<ActionDialog
			title={`Remove ${role.name} from ${count(chosen.length, "person", "people")}?`}
			action="Remove role"
			isDangerous
			asksReason
			done={answer("Role removed.")}
			run={(reason) =>
				client.roles.changeMembers.mutate({
					roleId: role.id,
					add: [],
					remove: chosen.map(({ id }) => id),
					reason,
				})
			}
			onDone={onDone}
			onClose={onClose}
		>
			<p>{chosen.map(({ name }) => name).join(", ")}</p>
			<p>{SIGNS_OUT}</p>
		</ActionDialog>
	);
}

interface ChooseProps {
	person: Chosen;
	chosen: readonly Chosen[];
	onChange: (chosen: Chosen[]) => void;
}

function Choose({ person, chosen, onChange }: ChooseProps) {
	return (
		<input
			type="checkbox"
			aria-label={`Choose ${person.name}`}
			checked={chosen.some(({ id }) => id === person.id)}
			disabled={chosen.length >= AT_ONCE_MAX && !chosen.some(({ id }) => id === person.id)}
			onChange={() => onChange(toggle(chosen, person))}
		/>
	);
}

export function RoleMembers({ role, isLocked }: { role: RoleRow; isLocked: boolean }) {
	const { search, after } = useSearch({ from: "/app/roles/$id" });
	const setSearch = useSetSearch();
	const [chosen, setChosen] = useState<readonly Chosen[]>([]);
	const [open, setOpen] = useState<"add" | "remove" | null>(null);
	const find = useCallback(
		(text: string | undefined) => void setSearch({ search: text }, { replace: true }),
		[setSearch],
	);
	const members = useQuery(
		trpc.roles.members.queryOptions({
			roleId: role.id,
			limit: pageLimit(pageSize()),
			...(search && { search }),
			...(after && { cursor: after }),
		}),
	);
	const pages = usePager(members.data ?? [], after);
	const nobody = search ? `No one with this role matches "${search}"` : "No one has this role";

	return (
		<div className="stack">
			<div className="row row-end">
				<SearchBox label="Find a person with this role" value={search} onSearch={find} />
				{!isLocked && <Button onClick={() => setOpen("add")}>Add people</Button>}
				{chosen.length > 0 && (
					<Button onClick={() => setOpen("remove")}>
						Remove the role from {count(chosen.length, "person", "people")}
					</Button>
				)}
			</div>
			<PagedRecords
				isPlain
				query={members}
				pages={pages}
				what="the people"
				rows="people"
				label={`People with the role ${role.name}`}
				empty={<Empty isPlain title={nobody} />}
			>
				{(person) => (
					<RecordRow
						key={person.id}
						mark={
							!isLocked && (
								<Choose person={person} chosen={chosen} onChange={setChosen} />
							)
						}
						title={<PersonName id={person.id} name={person.name} />}
						detail={person.email}
						facts={person.disabledAt && "Disabled"}
					/>
				)}
			</PagedRecords>
			{open === "add" && <AddPeople role={role} onClose={() => setOpen(null)} />}
			{open === "remove" && (
				<RemovePeople
					role={role}
					chosen={chosen}
					onDone={() => setChosen([])}
					onClose={() => setOpen(null)}
				/>
			)}
		</div>
	);
}
