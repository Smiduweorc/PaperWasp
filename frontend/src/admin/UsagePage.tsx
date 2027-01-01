import { useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import type { inferOutput } from "@trpc/tanstack-react-query";
import { useState } from "react";
import { trpc } from "../shared/api/client";
import { formatBytes, formatNumber } from "../shared/format";
import { may, useDepartmentNames } from "../shared/session/departments";
import { useMe } from "../shared/session/session";
import { Button } from "../shared/ui/Button";
import { SelectField } from "../shared/ui/Field";
import { useSetSearch } from "../shared/ui/listSearch";
import { Page, Section } from "../shared/ui/Page";
import { Loaded } from "../shared/ui/States";
import { type Column, Table } from "../shared/ui/Table";
import { saveCsv, toCsv } from "../shared/usage/csv";
import { type Caller, callerName, PeopleTable } from "../shared/usage/PeopleTable";
import { rangeOf } from "../shared/usage/period";
import { cpuTime, failedOf, Usage, UsageFilters } from "../shared/usage/Usage";
import { Guard } from "./Guard";
import { mayOpen } from "./places";

type Department = inferOutput<typeof trpc.usage.departments>[number];
type Sort = "tasks" | "failed" | "people" | "inputBytes" | "cpuMillis" | "storedBytes";

const HEAD = [
	"Department",
	"Files",
	"Failed",
	"People",
	"Bytes in",
	"Computing ms",
	"Bytes stored",
	"Files stored",
];

function departmentColumns(
	isLinked: boolean,
	sort: Sort,
	onSort: (key: Sort) => void,
): Column<Department>[] {
	const by = (key: Sort) => ({ isActive: sort === key, onSort: () => onSort(key) });

	return [
		{
			name: "Department",
			cell: ({ departmentId, name }) =>
				isLinked ? (
					<Link
						to="/departments/$id"
						params={{ id: departmentId }}
						search={{ tab: "usage" }}
					>
						{name}
					</Link>
				) : (
					name
				),
		},
		{
			name: "Files",
			isNumber: true,
			sort: by("tasks"),
			cell: (row) => formatNumber(row.tasks),
		},
		{
			name: "Failed",
			isNumber: true,
			sort: by("failed"),
			cell: (row) => failedOf(row.failed, row.tasks),
		},
		{
			name: "People",
			isNumber: true,
			sort: by("people"),
			cell: (row) => formatNumber(row.people),
		},
		{
			name: "Data",
			isNumber: true,
			sort: by("inputBytes"),
			cell: (row) => formatBytes(row.inputBytes),
		},
		{
			name: "Computing time",
			isNumber: true,
			sort: by("cpuMillis"),
			cell: (row) => cpuTime(row.cpuMillis),
		},
		{
			name: "Stored now",
			isNumber: true,
			sort: by("storedBytes"),
			cell: (row) => formatBytes(row.storedBytes),
		},
	];
}

/** All departments come in one answer, so they are sorted here. */
function DepartmentTable({ range }: { range: { from: string; to: string } }) {
	const me = useMe();
	const [sort, setSort] = useState<Sort>("tasks");
	const departments = useQuery(trpc.usage.departments.queryOptions(range));
	const rows = [...(departments.data ?? [])].sort((a, b) => b[sort] - a[sort]);
	const save = () =>
		saveCsv(
			"paperwasp-departments.csv",
			toCsv(
				HEAD,
				rows.map((row) => [
					row.name,
					row.tasks,
					row.failed,
					row.people,
					row.inputBytes,
					row.cpuMillis,
					row.storedBytes,
					row.storedFiles,
				]),
			),
		);

	return (
		<Section
			title="Departments"
			action={rows.length > 0 && <Button onClick={save}>Download CSV</Button>}
		>
			<Loaded query={departments} what="the departments">
				{() => (
					<Table
						caption="Departments"
						columns={departmentColumns(mayOpen(me, "/departments"), sort, setSort)}
						rows={rows}
						keyOf={({ departmentId }) => departmentId}
					/>
				)}
			</Loaded>
		</Section>
	);
}

export function usePersonLink() {
	const me = useMe();

	return (caller: Caller) =>
		caller.isService || caller.name === null || !may(me, "people.view") ? (
			callerName(caller)
		) : (
			<Link to="/people/$id" params={{ id: caller.callerId }} search={{ tab: "usage" }}>
				{callerName(caller)}
			</Link>
		);
}

function UsageContent() {
	const search = useSearch({ from: "/app/usage" });
	const setSearch = useSetSearch();
	const { list } = useDepartmentNames();
	const personLink = usePersonLink();
	const range = rangeOf(search);
	const { department } = search;

	return (
		<Page title="Usage">
			<div className="stack-wide">
				<UsageFilters search={search}>
					<SelectField
						label="Department"
						value={department ?? ""}
						onChange={({ target }) =>
							setSearch({ department: target.value || undefined, offset: undefined })
						}
					>
						<option value="">All departments</option>
						{list.map(({ id, name }) => (
							<option key={id} value={id}>
								{name}
							</option>
						))}
					</SelectField>
				</UsageFilters>
				<Usage search={search} departmentId={department} />
				{range && !department && <DepartmentTable range={range} />}
				<PeopleTable search={search} departmentId={department} nameOf={personLink} />
			</div>
		</Page>
	);
}

export const UsagePage = () => (
	<Guard place="/usage">
		<UsageContent />
	</Guard>
);
