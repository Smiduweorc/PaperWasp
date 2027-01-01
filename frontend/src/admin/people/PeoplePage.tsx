import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useMatchRoute, useNavigate, useSearch } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import { trpc } from "../../shared/api/client";
import { may } from "../../shared/session/departments";
import { useMe } from "../../shared/session/session";
import { Button } from "../../shared/ui/Button";
import { pageLimit, pageSize, usePager, useSetSearch } from "../../shared/ui/listSearch";
import { Page } from "../../shared/ui/Page";
import { PagedRecords } from "../../shared/ui/PagedRecords";
import { RecordRow, recordLink } from "../../shared/ui/Records";
import { SearchBox } from "../../shared/ui/SearchBox";
import { Split } from "../../shared/ui/Split";
import { Empty } from "../../shared/ui/States";
import { Guard } from "../Guard";
import { Invite, type Invited, InviteOutcome, wentWell } from "./Invite";

function List() {
	const { search, after } = useSearch({ from: "/app/people" });
	const setSearch = useSetSearch();
	const find = useCallback(
		(text: string | undefined) => void setSearch({ search: text }, { replace: true }),
		[setSearch],
	);
	const people = useQuery(
		trpc.people.list.queryOptions({
			limit: pageLimit(pageSize()),
			...(search && { search }),
			...(after && { cursor: after }),
		}),
	);
	const pages = usePager(people.data ?? [], after);

	return (
		<div className="stack">
			<SearchBox label="Find by name or email" value={search} onSearch={find} />
			<PagedRecords
				query={people}
				pages={pages}
				what="the people"
				rows="people"
				label="People"
				empty={<Empty title={search ? `No one matches "${search}"` : "No people yet"} />}
			>
				{({ id, name, email, roles, disabledAt }) => (
					<RecordRow
						key={id}
						title={
							<Link
								to="/people/$id"
								params={{ id }}
								search={({ search, after }) => ({ search, after })}
								state
								resetScroll={false}
								className={recordLink}
							>
								{name}
							</Link>
						}
						detail={email}
						facts={disabledAt ? "Disabled" : roles.map((role) => role.name).join(", ")}
					/>
				)}
			</PagedRecords>
		</div>
	);
}

export function PeoplePage() {
	const me = useMe();
	const isOpen = useMatchRoute()({ to: "/people/$id" }) !== false;
	const { invite, into } = useSearch({ from: "/app/people" });
	const [isInviting, setInviting] = useState(false);
	const [invited, setInvited] = useState<Invited | null>(null);
	const navigate = useNavigate();
	const mayInvite = may(me, "people.invite");
	const open = ({ person }: Invited) => {
		setInvited(null);
		void navigate({ to: "/people/$id", params: { id: person.id } });
	};

	return (
		<Guard place="/people">
			<Page
				title="People"
				action={
					mayInvite && (
						<Button kind="primary" onClick={() => setInviting(true)}>
							Invite a person
						</Button>
					)
				}
			>
				<Split list={<List />} detail={isOpen && <Outlet />} />
				{mayInvite && (isInviting || invite !== undefined) && (
					<Invite
						search={invite}
						into={into}
						onInvited={(result) =>
							wentWell(result) ? open(result) : setInvited(result)
						}
						onClose={() => {
							setInviting(false);
							if (invite) void navigate({ to: "/people", replace: true });
						}}
					/>
				)}
				{invited && <InviteOutcome invited={invited} onClose={() => open(invited)} />}
			</Page>
		</Guard>
	);
}
