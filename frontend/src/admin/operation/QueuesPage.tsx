import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { inferOutput } from "@trpc/tanstack-react-query";
import { useState } from "react";
import { client, trpc } from "../../shared/api/client";
import { formatDuration, formatNumber } from "../../shared/format";
import { may } from "../../shared/session/departments";
import { useMe } from "../../shared/session/session";
import { ActionDialog } from "../../shared/ui/ActionDialog";
import { Button } from "../../shared/ui/Button";
import { Page } from "../../shared/ui/Page";
import { Loaded } from "../../shared/ui/States";
import { type Column, Table } from "../../shared/ui/Table";
import { Time } from "../../shared/ui/Time";
import { FAMILY_NAMES } from "../../shared/words";
import { Guard } from "../Guard";
import { PersonName, useNames } from "../names";

type Row = inferOutput<typeof trpc.operation.overview>["families"][number];

function PauseDialog({ row, onClose }: { row: Row; onClose: () => void }) {
	const { family, pause } = row;
	const name = FAMILY_NAMES[family];

	return (
		<ActionDialog
			title={pause ? `Resume ${name.toLowerCase()}?` : `Pause ${name.toLowerCase()}?`}
			action={pause ? "Resume" : "Pause"}
			asksReason
			run={(reason) =>
				pause
					? client.operation.resume.mutate({ family, reason })
					: client.operation.pause.mutate({ family, reason })
			}
			onClose={onClose}
		>
			<p>
				{pause
					? "Waiting files will be converted again."
					: "Conversions that are already running will finish. New ones wait until you resume."}
			</p>
		</ActionDialog>
	);
}

const tasks = (row: Row, status: "waiting" | "running" | "failed", value: number) =>
	value === 0 ? (
		"0"
	) : (
		<Link
			to="/conversions"
			search={{ family: row.family, status }}
			aria-label={`${FAMILY_NAMES[row.family]}, ${status}: ${value}`}
		>
			{formatNumber(value)}
		</Link>
	);

export function Queues({ rows }: { rows: readonly Row[] }) {
	const me = useMe();
	const [asked, setAsked] = useState<Row | null>(null);
	const nameOf = useNames(rows.map(({ pause }) => pause?.pausedById));
	const mayPause = may(me, "operation.pause_converters");
	const columns: Column<Row>[] = [
		{ name: "Type", cell: ({ family }) => <strong>{FAMILY_NAMES[family]}</strong> },
		{
			name: "State",
			isText: true,
			cell: ({ pause }) =>
				pause ? (
					<>
						Paused <Time at={pause.pausedAt} /> by{" "}
						<PersonName id={pause.pausedById} name={nameOf(pause.pausedById)} />:{" "}
						{pause.reason}
					</>
				) : (
					"Running"
				),
		},
		{
			name: "Waiting",
			isNumber: true,
			cell: (row) => tasks(row, "waiting", row.waiting + row.queued),
		},
		{
			name: "Oldest",
			isNumber: true,
			cell: ({ oldestSeconds }) =>
				oldestSeconds === null ? "-" : formatDuration(oldestSeconds * 1000),
		},
		{
			name: "Converting",
			isNumber: true,
			cell: (row) => tasks(row, "running", row.running),
		},
		{
			name: "Done last hour",
			isNumber: true,
			cell: ({ completedLastHour }) => formatNumber(completedLastHour),
		},
		{
			name: "Failed last hour",
			isNumber: true,
			cell: (row) => tasks(row, "failed", row.failedLastHour),
		},
	];
	if (mayPause) {
		columns.splice(2, 0, {
			name: "Action",
			cell: (row) => (
				<Button
					aria-label={`${row.pause ? "Resume" : "Pause"} ${FAMILY_NAMES[row.family]}`}
					onClick={() => setAsked(row)}
				>
					{row.pause ? "Resume" : "Pause"}
				</Button>
			),
		});
	}

	return (
		<>
			<Table caption="Queues" columns={columns} rows={rows} keyOf={({ family }) => family} />
			{asked && <PauseDialog row={asked} onClose={() => setAsked(null)} />}
		</>
	);
}

export function QueuesPage() {
	const overview = useQuery(
		trpc.operation.overview.queryOptions(undefined, { refetchInterval: 5_000 }),
	);

	return (
		<Guard place="/queues">
			<Page title="Queues">
				<Loaded query={overview} what="the queues">
					{({ families }) => <Queues rows={families} />}
				</Loaded>
			</Page>
		</Guard>
	);
}
