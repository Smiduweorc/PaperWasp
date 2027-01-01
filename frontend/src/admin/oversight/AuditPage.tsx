import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useMatchRoute, useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { trpc } from "../../shared/api/client";
import { may, mayHere, useDepartmentNames } from "../../shared/session/departments";
import { useMe } from "../../shared/session/session";
import { Button } from "../../shared/ui/Button";
import { Cell } from "../../shared/ui/Cell";
import { Check, SelectField, TextField } from "../../shared/ui/Field";
import { Filters } from "../../shared/ui/Filters";
import { pageLimit, pageSize, usePager, useSetSearch } from "../../shared/ui/listSearch";
import { Page } from "../../shared/ui/Page";
import { PagedRecords } from "../../shared/ui/PagedRecords";
import { RecordRow, recordLink } from "../../shared/ui/Records";
import { Split } from "../../shared/ui/Split";
import { Empty } from "../../shared/ui/States";
import { Time } from "../../shared/ui/Time";
import { AUDIT_ACTIONS } from "../../shared/words";
import { Guard } from "../Guard";
import { useSentenceNames } from "../names";
import type { AuditSearch } from "../router";
import { ExportDialog, SealState } from "./AuditTools";
import { auditFilter, LOOK_ONCE } from "./auditQuery";
import { eventTitle, peopleInEvent } from "./eventTitle";
import { WhoFilter } from "./WhoFilter";

const ACTIONS = Object.entries(AUDIT_ACTIONS).sort(([, a], [, b]) => a.localeCompare(b));

function AuditFilters({ search, mustChoose }: { search: AuditSearch; mustChoose: boolean }) {
	const me = useMe();
	const setSearch = useSetSearch();
	const { list } = useDepartmentNames();
	const departments = mustChoose
		? list.filter(({ id }) => mayHere(me, "audit.view_department", id))
		: list;

	return (
		<Filters>
			<WhoFilter actor={search.actor} />
			<SelectField
				label="What happened"
				value={search.action ?? ""}
				onChange={({ target }) => setSearch({ action: target.value || undefined })}
			>
				<option value="">Everything</option>
				{ACTIONS.map(([action, name]) => (
					<option key={action} value={action}>
						{name}
					</option>
				))}
			</SelectField>
			<SelectField
				label="Result"
				value={search.result ?? ""}
				onChange={({ target }) => setSearch({ result: target.value || undefined })}
			>
				<option value="">All</option>
				<option value="allowed">Allowed</option>
				<option value="refused">Refused</option>
			</SelectField>
			<SelectField
				label="Department"
				value={search.department ?? ""}
				onChange={({ target }) => setSearch({ department: target.value || undefined })}
			>
				{!mustChoose && <option value="">All</option>}
				{departments.map(({ id, name }) => (
					<option key={id} value={id}>
						{name}
					</option>
				))}
			</SelectField>
			<TextField
				label="From"
				type="date"
				max={search.to}
				value={search.from ?? ""}
				onChange={({ target }) => setSearch({ from: target.value || undefined })}
			/>
			<TextField
				label="To"
				type="date"
				min={search.from}
				value={search.to ?? ""}
				onChange={({ target }) => setSearch({ to: target.value || undefined })}
			/>
		</Filters>
	);
}

/** Filters that come from a link on another page, and the way out of them. */
function Narrowed({ target }: AuditSearch) {
	const setSearch = useSetSearch();

	if (!target) return null;

	return (
		<div className="row">
			<p>Showing only events about one person or item.</p>
			<Button onClick={() => setSearch({ target: undefined })}>Show all</Button>
		</div>
	);
}

const LOOKS = ["audit.viewed", "audit.verified"];

/** Every visit adds such an event, which would soon hide the others. */
const isHidingLooks = ({ looks, action }: AuditSearch): boolean =>
	!looks && !LOOKS.includes(action ?? "");

function LooksSwitch({ search }: { search: AuditSearch }) {
	const setSearch = useSetSearch();
	if (LOOKS.includes(search.action ?? "")) return null;

	return (
		<Check
			label="Also show when the audit trail was opened or checked"
			hint={search.looks ? undefined : "These events are recorded, but hidden in this list."}
			checked={search.looks ?? false}
			onChange={({ target }) => setSearch({ looks: target.checked || undefined })}
		/>
	);
}

function List({ search, mustChoose }: { search: AuditSearch; mustChoose: boolean }) {
	const { after } = search;
	const events = useQuery(
		trpc.audit.list.queryOptions(
			{
				limit: pageLimit(pageSize()),
				...auditFilter(search),
				...(isHidingLooks(search) && { withoutLooks: true }),
				...(after && { cursor: after }),
			},
			LOOK_ONCE,
		),
	);
	const pages = usePager(events.data ?? [], after);
	const names = useSentenceNames(pages.shown.flatMap(peopleInEvent));

	return (
		<div className="stack">
			<AuditFilters search={search} mustChoose={mustChoose} />
			<Narrowed {...search} />
			<LooksSwitch search={search} />
			<PagedRecords
				isPlain
				query={events}
				pages={pages}
				what="the audit trail"
				rows="events"
				label="Events, newest first"
				empty={<Empty isPlain title="No events match" />}
			>
				{(event) => (
					<RecordRow
						key={event.id}
						mark={<Cell state={event.result === "refused" ? "failed" : "done"} />}
						title={
							<Link
								to="/audit/$id"
								params={{ id: event.id }}
								search={{ ...search, at: event.at }}
								state
								resetScroll={false}
								className={recordLink}
							>
								{eventTitle(event, names)}
							</Link>
						}
						detail={
							event.actorId
								? names.person(event.actorId)
								: event.serviceAccountId
									? "A service account"
									: "PaperWasp"
						}
						facts={
							<>
								{event.result === "refused" && <span>Refused</span>}
								<Time at={event.at} />
							</>
						}
					/>
				)}
			</PagedRecords>
		</div>
	);
}

export function AuditPage() {
	const me = useMe();
	const given = useSearch({ from: "/app/audit" });
	const isOpen = useMatchRoute()({ to: "/audit/$id" }) !== false;
	const [isExporting, setExporting] = useState(false);
	const maySeeAll = may(me, "audit.view_all");
	// Whoever may only see one department has to name it, so the first one is chosen.
	const first = me.departments.find(({ permissions }) =>
		permissions.includes("audit.view_department"),
	);
	const search = maySeeAll ? given : { ...given, department: given.department ?? first?.id };

	return (
		<Guard place="/audit">
			<Page
				title="Audit trail"
				action={
					may(me, "audit.export") && (
						<Button onClick={() => setExporting(true)}>Export</Button>
					)
				}
			>
				{maySeeAll && !isOpen && <SealState />}
				<Split
					list={<List search={search} mustChoose={!maySeeAll} />}
					detail={isOpen && <Outlet />}
				/>
				{isExporting && (
					<ExportDialog search={search} onClose={() => setExporting(false)} />
				)}
			</Page>
		</Guard>
	);
}
