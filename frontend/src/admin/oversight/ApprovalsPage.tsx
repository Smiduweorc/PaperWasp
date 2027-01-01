import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useMatchRoute, useSearch } from "@tanstack/react-router";
import { trpc } from "../../shared/api/client";
import { may } from "../../shared/session/departments";
import { useMe } from "../../shared/session/session";
import { Cell } from "../../shared/ui/Cell";
import { SelectField } from "../../shared/ui/Field";
import { Filters } from "../../shared/ui/Filters";
import { pageLimit, pageSize, usePager, useSetSearch } from "../../shared/ui/listSearch";
import { Page } from "../../shared/ui/Page";
import { PagedRecords } from "../../shared/ui/PagedRecords";
import { RecordRow, recordLink } from "../../shared/ui/Records";
import { Split } from "../../shared/ui/Split";
import { Empty } from "../../shared/ui/States";
import { Time } from "../../shared/ui/Time";
import { APPROVAL_STATES } from "../filters";
import { useSentenceNames } from "../names";
import { APPROVAL_WORDS, type Approval, peopleOf } from "./ApprovalText";
import { requestTitle } from "./requests";

/** `mine` is missing for people who only ever see their own. */
function ApprovalFilters({ status, mine }: { status: string; mine: boolean | undefined }) {
	const setSearch = useSetSearch();

	return (
		<Filters>
			<SelectField
				label="State"
				value={status}
				onChange={({ target }) =>
					setSearch({ status: target.value === "pending" ? undefined : target.value })
				}
			>
				{APPROVAL_STATES.map((one) => (
					<option key={one} value={one}>
						{APPROVAL_WORDS[one].name}
					</option>
				))}
				<option value="all">All</option>
			</SelectField>
			{mine !== undefined && (
				<SelectField
					label="Asked by"
					value={mine ? "me" : ""}
					onChange={({ target }) => setSearch({ mine: target.value ? true : undefined })}
				>
					<option value="">Anyone</option>
					<option value="me">Me</option>
				</SelectField>
			)}
		</Filters>
	);
}

function OpenLink({ approval, title }: { approval: Approval; title: string }) {
	const search = useSearch({ from: "/app/approvals" });

	return (
		<Link
			to="/approvals/$id"
			params={{ id: approval.id }}
			search={search}
			state
			resetScroll={false}
			className={recordLink}
		>
			{title}
		</Link>
	);
}

function List() {
	const search = useSearch({ from: "/app/approvals" });
	const { status = "pending", after } = search;
	const me = useMe();
	const mayDecide = may(me, "approvals.decide");
	const mine = search.mine ?? !mayDecide;
	const approvals = useQuery(
		trpc.approvals.list.queryOptions({
			limit: pageLimit(pageSize()),
			...(mine && { mine }),
			...(status !== "all" && { status }),
			...(after && { cursor: after }),
		}),
	);
	const pages = usePager(approvals.data ?? [], after);
	const names = useSentenceNames(pages.shown.flatMap(peopleOf));

	return (
		<div className="stack">
			<ApprovalFilters status={status} mine={mayDecide ? mine : undefined} />
			<PagedRecords
				isPlain
				query={approvals}
				pages={pages}
				what="approvals"
				rows="requests"
				label="Requests, newest first"
				empty={
					<Empty
						isPlain
						title={
							status === "pending" ? "No requests need approval" : "No requests match"
						}
					/>
				}
			>
				{(approval) => (
					<RecordRow
						key={approval.id}
						mark={<Cell state={APPROVAL_WORDS[approval.status].cell} />}
						title={
							<OpenLink
								approval={approval}
								title={requestTitle(approval.action, approval.input, names)}
							/>
						}
						detail={approval.reason}
						facts={
							<>
								<span>
									{approval.requestedById === me.id
										? "You"
										: names.person(approval.requestedById)}
								</span>
								<Time at={approval.createdAt} />
							</>
						}
					/>
				)}
			</PagedRecords>
		</div>
	);
}

export function ApprovalsPage() {
	const isOpen = useMatchRoute()({ to: "/approvals/$id" }) !== false;

	return (
		<Page title="Approvals">
			<Split list={<List />} detail={isOpen && <Outlet />} />
		</Page>
	);
}
