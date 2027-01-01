import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useMatchRoute, useSearch } from "@tanstack/react-router";
import { trpc } from "../../shared/api/client";
import { formatBytes } from "../../shared/format";
import { useDepartmentNames } from "../../shared/session/departments";
import { Button } from "../../shared/ui/Button";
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
import { FAMILIES, FAMILY_NAMES } from "../../shared/words";
import { TASK_STATES } from "../filters";
import { Guard } from "../Guard";
import { DepartmentName, PersonName } from "../names";
import { TASK_WORDS, taskState, taskTitle } from "./words";

/** Says whose conversions are shown, when the list came from somebody's page. */
function About({ id }: { id: string }) {
	const setSearch = useSetSearch();
	const { nameOf } = useDepartmentNames();
	const people = useQuery(trpc.people.names.queryOptions({ ids: [id] }));
	const person = people.data?.[0];

	return (
		<div className="row">
			<p>
				Only from{" "}
				<strong>
					{nameOf(id) ? (
						<DepartmentName id={id} />
					) : person ? (
						<PersonName id={id} name={person.name} />
					) : (
						`the number ${id}`
					)}
				</strong>
			</p>
			<Button onClick={() => setSearch({ about: undefined })}>Show all</Button>
		</div>
	);
}

function TaskFilters({
	status,
	family,
}: {
	status: string | undefined;
	family: string | undefined;
}) {
	const setSearch = useSetSearch();

	return (
		<Filters>
			<SelectField
				label="State"
				value={status ?? ""}
				onChange={({ target }) => setSearch({ status: target.value || undefined })}
			>
				<option value="">All</option>
				{TASK_STATES.map((one) => (
					<option key={one} value={one}>
						{TASK_WORDS[one].name}
					</option>
				))}
			</SelectField>
			<SelectField
				label="Type"
				value={family ?? ""}
				onChange={({ target }) => setSearch({ family: target.value || undefined })}
			>
				<option value="">All</option>
				{FAMILIES.map((one) => (
					<option key={one} value={one}>
						{FAMILY_NAMES[one]}
					</option>
				))}
			</SelectField>
		</Filters>
	);
}

function List() {
	const search = useSearch({ from: "/app/conversions" });
	const { status, family, about, after } = search;
	const tasks = useQuery(
		trpc.operation.tasks.queryOptions(
			{
				limit: pageLimit(pageSize()),
				...(status && { status }),
				...(family && { family }),
				...(about && { id: about }),
				...(after && { cursor: after }),
			},
			{ refetchInterval: 15_000 },
		),
	);
	const pages = usePager(tasks.data ?? [], after);

	return (
		<div className="stack">
			<TaskFilters status={status} family={family} />
			{about && <About id={about} />}
			<PagedRecords
				query={tasks}
				pages={pages}
				what="the conversions"
				rows="conversions"
				label="Conversions, newest first"
				empty={<Empty title="No conversions match" />}
			>
				{(task) => (
					<RecordRow
						key={task.id}
						mark={<Cell state={TASK_WORDS[task.status].cell} />}
						title={
							<Link
								to="/conversions/$id"
								params={{ id: task.id }}
								search={search}
								state
								resetScroll={false}
								className={recordLink}
							>
								{taskTitle(task)}
							</Link>
						}
						detail={taskState(task)}
						facts={
							<>
								<span>{task.department}</span>
								<span>{formatBytes(task.size)}</span>
								<Time at={task.createdAt} />
							</>
						}
					/>
				)}
			</PagedRecords>
		</div>
	);
}

export function ConversionsPage() {
	const isOpen = useMatchRoute()({ to: "/conversions/$id" }) !== false;

	return (
		<Guard place="/conversions">
			<Page title="Conversions">
				<Split list={<List />} detail={isOpen && <Outlet />} />
			</Page>
		</Guard>
	);
}
