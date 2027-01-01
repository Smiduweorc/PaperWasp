import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useCallback, useState } from "react";
import { client, trpc } from "../api/client";
import { count } from "../format";
import { ActionDialog } from "../ui/ActionDialog";
import { Button } from "../ui/Button";
import { Dialog, DialogActions } from "../ui/Dialog";
import { useSetSearch } from "../ui/listSearch";
import { Menu, MenuItem } from "../ui/Menu";
import { RecordRow, Records } from "../ui/Records";
import { SearchBox } from "../ui/SearchBox";
import { Empty, Loaded, Problem } from "../ui/States";
import { useAction } from "../useAction";
import { FindPerson } from "./FindPerson";

interface Member {
	id: string;
	name: string;
	email: string;
}

const matching = (rows: readonly Member[], search = "") => {
	const text = search.toLowerCase();

	return rows.filter(({ name, email }) => `${name} ${email}`.toLowerCase().includes(text));
};

/** Drawing thousands of rows helps nobody; the search narrows them. */
const SHOWN_MAX = 200;

function AddPeople({
	departmentId,
	members,
	whenNobody,
	onClose,
}: {
	departmentId: string;
	members: readonly Member[];
	whenNobody: Props["whenNobody"];
	onClose: () => void;
}) {
	const add = useAction(({ id }: { id: string; name: string }) =>
		client.departments.setMember.mutate({ departmentId, userId: id, member: true }),
	);

	return (
		<Dialog title="Add people" onClose={onClose}>
			<FindPerson
				departmentId={departmentId}
				action="Add"
				whenNobody={whenNobody}
				already={(id) =>
					members.some((member) => member.id === id) && <span>Already a member</span>
				}
				onChoose={(person) => add.mutate(person)}
			/>
			<p role="status">{add.isSuccess && `${add.variables.name} was added.`}</p>
			<Problem error={add.error} />
			<DialogActions>
				<Button onClick={onClose}>Done</Button>
			</DialogActions>
		</Dialog>
	);
}

function MemberMenu({ name, onTakeOut }: { name: string; onTakeOut: () => void }) {
	return (
		<Menu label={`More for ${name}`}>
			<MenuItem danger onClick={onTakeOut}>
				Remove from the department
			</MenuItem>
		</Menu>
	);
}

export function TakeOut({
	departmentId,
	departmentName = "the department",
	member,
	onClose,
}: {
	departmentId: string;
	departmentName?: string;
	member: Pick<Member, "id" | "name">;
	onClose: () => void;
}) {
	return (
		<ActionDialog
			title={`Remove ${member.name} from ${departmentName}?`}
			action="Remove"
			isDangerous
			done={`${member.name} is no longer in ${departmentName}.`}
			run={() =>
				client.departments.setMember.mutate({
					departmentId,
					userId: member.id,
					member: false,
				})
			}
			onClose={onClose}
		>
			<p>
				They will no longer be able to open their conversions and files in this department.
			</p>
		</ActionDialog>
	);
}

interface Props {
	departmentId: string;
	search: string | undefined;
	/** The name, as a link to the person where this app has such a page. */
	nameOf: (member: Member) => ReactNode;
	/** Offered when the search for a new member finds no account. */
	whenNobody?: ((search: string) => ReactNode) | undefined;
}

interface ListProps extends Pick<Props, "search" | "nameOf"> {
	found: readonly Member[];
	onTakeOut: (member: Member) => void;
}

function MemberList({ found, search, nameOf, onTakeOut }: ListProps) {
	if (found.length === 0) {
		return (
			<Empty
				title={
					search ? `No member matches "${search}"` : "This department has no members yet"
				}
			/>
		);
	}

	return (
		<>
			<Records label="Members">
				{found.slice(0, SHOWN_MAX).map((member) => (
					<RecordRow
						key={member.id}
						title={nameOf(member)}
						detail={member.email}
						actions={
							<MemberMenu name={member.name} onTakeOut={() => onTakeOut(member)} />
						}
					/>
				))}
			</Records>
			<p className="muted small">
				{count(found.length, "member")}
				{found.length > SHOWN_MAX &&
					`, the first ${SHOWN_MAX} are shown. Search to find others.`}
			</p>
		</>
	);
}

export function Members({ departmentId, search, nameOf, whenNobody }: Props) {
	const members = useQuery(trpc.departments.members.queryOptions({ departmentId }));
	const setSearch = useSetSearch();
	const [isAdding, setAdding] = useState(false);
	const [leaving, setLeaving] = useState<Member | null>(null);
	const find = useCallback(
		(text: string | undefined) => void setSearch({ search: text }, { replace: true }),
		[setSearch],
	);

	return (
		<Loaded query={members} what="the members">
			{(rows) => {
				const found = matching(rows, search);

				return (
					<div className="stack">
						<div className="row row-end">
							<SearchBox label="Find a member" value={search} onSearch={find} />
							<Button kind="primary" onClick={() => setAdding(true)}>
								Add people
							</Button>
						</div>
						<MemberList
							found={found}
							search={search}
							nameOf={nameOf}
							onTakeOut={setLeaving}
						/>
						{isAdding && (
							<AddPeople
								departmentId={departmentId}
								members={rows}
								whenNobody={whenNobody}
								onClose={() => setAdding(false)}
							/>
						)}
						{leaving && (
							<TakeOut
								departmentId={departmentId}
								member={leaving}
								onClose={() => setLeaving(null)}
							/>
						)}
					</div>
				);
			}}
		</Loaded>
	);
}
