import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import type { inferOutput } from "@trpc/tanstack-react-query";
import type { ReactNode } from "react";
import { client, trpc } from "../api/client";
import { formatBytes, formatNumber } from "../format";
import { Button } from "../ui/Button";
import { useSetSearch } from "../ui/listSearch";
import { Section } from "../ui/Page";
import { Empty, Loaded, Problem } from "../ui/States";
import { type Column, Table } from "../ui/Table";
import { Time } from "../ui/Time";
import { saveCsv, toCsv } from "./csv";
import { type PeopleSort, rangeOf, type UsageSearch } from "./period";
import { cpuTime, failedOf } from "./Usage";

export type Caller = inferOutput<typeof trpc.usage.callers>[number];

const PAGE = 25;
const EXPORT_PAGE = 100;

export const callerName = ({ name, isService }: Pick<Caller, "name" | "isService">): string =>
	name ?? (isService ? "A deleted service account" : "A deleted account");

async function everybody(filter: Parameters<typeof client.usage.callers.query>[0]) {
	const all: Caller[] = [];

	for (;;) {
		const rows = await client.usage.callers.query({
			...filter,
			offset: all.length,
			limit: EXPORT_PAGE,
		});
		all.push(...rows);
		if (rows.length < EXPORT_PAGE) return all;
	}
}

const csvOf = (rows: readonly Caller[]) =>
	toCsv(
		[
			"Name",
			"Email",
			"Kind",
			"Files",
			"Failed",
			"Bytes in",
			"Bytes out",
			"Computing ms",
			"Last active",
		],
		rows.map((row) => [
			callerName(row),
			row.email,
			row.isService ? "System" : "Person",
			row.tasks,
			row.failed,
			row.inputBytes,
			row.outputBytes,
			row.cpuMillis,
			row.lastHour,
		]),
	);

interface Props {
	search: UsageSearch;
	departmentId?: string | undefined;
	/** The name as a link to the person, where this app has such a page. */
	nameOf: (caller: Caller) => ReactNode;
}

/** Who used it most. Sorted by the server, because it holds more than one page. */
function columnsFor(
	nameOf: Props["nameOf"],
	sort: PeopleSort,
	onSort: (key: PeopleSort) => void,
): Column<Caller>[] {
	const sortBy = (key: PeopleSort) => ({
		isActive: sort === key,
		onSort: () => onSort(key),
	});

	return [
		{ name: "Name", cell: nameOf },
		{
			name: "Files",
			isNumber: true,
			sort: sortBy("tasks"),
			cell: (row) => formatNumber(row.tasks),
		},
		{
			name: "Failed",
			isNumber: true,
			sort: sortBy("failed"),
			cell: (row) => failedOf(row.failed, row.tasks),
		},
		{
			name: "Data",
			isNumber: true,
			sort: sortBy("inputBytes"),
			cell: (row) => formatBytes(row.inputBytes),
		},
		{
			name: "Computing time",
			isNumber: true,
			sort: sortBy("cpuMillis"),
			cell: (row) => cpuTime(row.cpuMillis),
		},
		{ name: "Last active", isNumber: true, cell: (row) => <Time at={row.lastHour} /> },
	];
}

function OffsetPages({ offset, hasNext }: { offset: number; hasNext: boolean }) {
	const setSearch = useSetSearch();

	return (
		<nav className="row" aria-label="Pages of people">
			<Button
				disabled={offset === 0}
				onClick={() => setSearch({ offset: Math.max(0, offset - PAGE) || undefined })}
			>
				Previous
			</Button>
			<Button disabled={!hasNext} onClick={() => setSearch({ offset: offset + PAGE })}>
				Next
			</Button>
		</nav>
	);
}

export function PeopleTable({ search, departmentId, nameOf }: Props) {
	const range = rangeOf(search);
	const { sort = "tasks", offset = 0 } = search;
	const setSearch = useSetSearch();
	const filter = {
		...(range ?? { from: "", to: "" }),
		sort,
		...(departmentId && { departmentId }),
	};
	const callers = useQuery(
		trpc.usage.callers.queryOptions(
			{ ...filter, offset, limit: PAGE + 1 },
			{ enabled: range !== undefined, placeholderData: keepPreviousData },
		),
	);
	const save = useMutation({
		mutationFn: async () => saveCsv("paperwasp-people.csv", csvOf(await everybody(filter))),
	});
	if (!range) return null;

	return (
		<Section
			title="People and service accounts"
			action={
				Boolean(callers.data?.length) && (
					<Button busy={save.isPending} onClick={() => save.mutate()}>
						Download CSV
					</Button>
				)
			}
		>
			<Problem error={save.error} />
			<Loaded query={callers} what="the people">
				{(rows) =>
					rows.length === 0 ? (
						<Empty
							title={
								offset > 0
									? "No more people"
									: "No one converted files in this period"
							}
						/>
					) : (
						<Table
							caption="People and service accounts"
							columns={columnsFor(nameOf, sort, (key) =>
								setSearch({ sort: key, offset: undefined }),
							)}
							rows={rows.slice(0, PAGE)}
							keyOf={(row) => row.callerId}
						/>
					)
				}
			</Loaded>
			{(offset > 0 || (callers.data?.length ?? 0) > PAGE) && (
				<OffsetPages offset={offset} hasNext={(callers.data?.length ?? 0) > PAGE} />
			)}
		</Section>
	);
}
