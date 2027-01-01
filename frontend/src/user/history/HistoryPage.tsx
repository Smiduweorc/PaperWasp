import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useMatchRoute, useSearch } from "@tanstack/react-router";
import { useCallback } from "react";
import { trpc } from "../../shared/api/client";
import { formatName } from "../../shared/formats";
import { mayHere } from "../../shared/session/departments";
import { useMe } from "../../shared/session/session";
import { buttonClass } from "../../shared/ui/Button";
import { Cell } from "../../shared/ui/Cell";
import { SelectField } from "../../shared/ui/Field";
import { Filters } from "../../shared/ui/Filters";
import { pageLimit, pageSize, usePager, useSetSearch } from "../../shared/ui/listSearch";
import { Page } from "../../shared/ui/Page";
import { PagedRecords } from "../../shared/ui/PagedRecords";
import { RecordRow, recordLink } from "../../shared/ui/Records";
import { SearchBox } from "../../shared/ui/SearchBox";
import { Split } from "../../shared/ui/Split";
import { Empty } from "../../shared/ui/States";
import { Time } from "../../shared/ui/Time";
import { useDepartment } from "../department";
import { DepartmentSelect } from "../Frame";
import { SHOWN } from "../filters";
import { FileRecords } from "./FileRecords";
import { describeJob, jobCell, jobTitle, starterName } from "./words";

const SHOWN_NAMES: Record<(typeof SHOWN)[number], string> = {
	active: "Still converting",
	completed: "Finished",
	failed: "With failures",
	cancelled: "Stopped",
	files: "Stored files",
};

type Show = Exclude<(typeof SHOWN)[number], "files"> | undefined;

function Jobs({ departmentId, show }: { departmentId: string; show: Show }) {
	const me = useMe();
	const { after, everybody } = useSearch({ from: "/app/history" });
	const mayAskForAll = everybody && mayHere(me, "files.view_department", departmentId);
	const jobs = useQuery(
		trpc.jobs.list.queryOptions(
			{
				departmentId,
				limit: pageLimit(pageSize()),
				...(show && { status: show }),
				...(mayAskForAll && { everybody: true }),
				...(after && { cursor: after }),
			},
			{ refetchInterval: 15_000 },
		),
	);
	const pages = usePager(jobs.data ?? [], after);

	return (
		<PagedRecords
			query={jobs}
			pages={pages}
			what="the conversions"
			rows="conversions"
			label="Conversions, newest first"
			empty={
				<Empty title={show || after ? "No conversions match" : "No conversions yet"}>
					{!show && !after && (
						<Link to="/convert" className={buttonClass("primary")}>
							Convert files
						</Link>
					)}
				</Empty>
			}
		>
			{(job) => (
				<RecordRow
					key={job.id}
					mark={<Cell state={jobCell(job)} />}
					title={
						<Link
							to="/history/$id"
							params={{ id: job.id }}
							search={(old) => old}
							state
							resetScroll={false}
							className={recordLink}
						>
							{jobTitle(job.firstFileName, job.taskCount)}
						</Link>
					}
					detail={`${describeJob(job)}, to ${job.targetFormats.map(formatName).join(", ")}`}
					facts={
						<>
							{mayAskForAll && <span>{starterName(job, me)}</span>}
							<Time at={job.createdAt} />
						</>
					}
				/>
			)}
		</PagedRecords>
	);
}

function HistoryFilters({ departmentId }: { departmentId: string }) {
	const me = useMe();
	const { show, search, everybody } = useSearch({ from: "/app/history" });
	const setSearch = useSetSearch();
	const find = useCallback(
		(text: string | undefined) => void setSearch({ search: text }, { replace: true }),
		[setSearch],
	);

	return (
		<Filters>
			<SearchBox label="Find a file by name" value={search} onSearch={find} />
			<SelectField
				label="Show"
				value={search ? "files" : (show ?? "")}
				disabled={search !== undefined}
				onChange={({ target }) => setSearch({ show: target.value || undefined })}
			>
				<option value="">All conversions</option>
				{SHOWN.map((name) => (
					<option key={name} value={name}>
						{SHOWN_NAMES[name]}
					</option>
				))}
			</SelectField>
			{mayHere(me, "files.view_department", departmentId) && (
				<SelectField
					label="Whose"
					value={everybody ? "all" : ""}
					disabled={search !== undefined || show === "files"}
					onChange={({ target }) =>
						setSearch({ everybody: target.value === "all" ? true : undefined })
					}
				>
					<option value="">Mine</option>
					<option value="all">Everyone's</option>
				</SelectField>
			)}
			<DepartmentSelect />
		</Filters>
	);
}

export function HistoryPage() {
	const departmentId = useDepartment();
	const { show, search } = useSearch({ from: "/app/history" });
	const isOpen = useMatchRoute()({ to: "/history/$id" }) !== false;

	return (
		<Page title="History">
			{departmentId ? (
				<Split
					list={
						<div className="stack reading">
							<HistoryFilters departmentId={departmentId} />
							{search || show === "files" ? (
								<FileRecords departmentId={departmentId} search={search} />
							) : (
								<Jobs departmentId={departmentId} show={show as Show} />
							)}
						</div>
					}
					detail={isOpen && <Outlet />}
				/>
			) : (
				<Empty title="You are not in a department yet">
					<p>Ask your administrator to add you to one.</p>
				</Empty>
			)}
		</Page>
	);
}
