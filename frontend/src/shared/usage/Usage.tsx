import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { inferOutput } from "@trpc/tanstack-react-query";
import type { ReactNode } from "react";
import { trpc } from "../api/client";
import { explainError } from "../errorCodes";
import { count, formatBytes, formatDuration, formatNumber } from "../format";
import { formatName } from "../formats";
import { SelectField, TextField } from "../ui/Field";
import { Filters } from "../ui/Filters";
import { useSetSearch } from "../ui/listSearch";
import { Loaded } from "../ui/States";
import { BarList } from "./BarList";
import styles from "./Chart.module.css";
import { ChartFrame, Legend } from "./ChartFrame";
import { HourGrid, hourName, weekdayName } from "./HourGrid";
import { PERIODS, type PeriodName, rangeOf, timeZone, type UsageSearch } from "./period";
import { describeChange } from "./scale";
import { type Point, TimeChart } from "./TimeChart";

type Summary = inferOutput<typeof trpc.usage.summary>;

const PERIOD_NAMES: Record<PeriodName, string> = {
	today: "Today",
	"7d": "Last 7 days",
	"30d": "Last 30 days",
	"90d": "Last 90 days",
	own: "Custom range",
};
const NOTHING = "Nothing was converted in this period.";
const BARS_MAX = 10;

const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
const hourFormat = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const dayFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const fullFormat = new Intl.DateTimeFormat(undefined, {
	weekday: "short",
	day: "numeric",
	month: "short",
});

/** The one row of filters. Everything on the page follows it. */
export function UsageFilters({ search, children }: { search: UsageSearch; children?: ReactNode }) {
	const setSearch = useSetSearch();
	const { period = "30d", from, to } = search;

	return (
		<Filters>
			<SelectField
				label="Period"
				value={period}
				onChange={({ target }) => setSearch({ period: target.value, offset: undefined })}
			>
				{PERIODS.map((name) => (
					<option key={name} value={name}>
						{PERIOD_NAMES[name]}
					</option>
				))}
			</SelectField>
			{period === "own" && (
				<>
					<TextField
						label="From"
						type="date"
						value={from ?? ""}
						max={to}
						onChange={({ target }) =>
							setSearch({ from: target.value || undefined, offset: undefined })
						}
					/>
					<TextField
						label="To"
						type="date"
						value={to ?? ""}
						min={from}
						onChange={({ target }) =>
							setSearch({ to: target.value || undefined, offset: undefined })
						}
					/>
				</>
			)}
			{children}
		</Filters>
	);
}

const failureRate = ({ completed, failed }: Summary["totals"]) =>
	completed + failed === 0 ? null : failed / (completed + failed);

function Figure({ name, value, before }: { name: string; value: string; before: string }) {
	return (
		<div>
			<dt>{name}</dt>
			<dd>{value}</dd>
			<dd>{before}</dd>
		</div>
	);
}

/** Two shares are compared by naming the earlier one: "2% more" would mean two things. */
const shareBefore = (share: number | null) =>
	share === null ? "no earlier data" : `${percent.format(share)} before`;

function Figures({
	now,
	before,
	hidePeople,
}: {
	now: Summary["totals"];
	before: Summary["totals"];
	hidePeople: boolean;
}) {
	const rate = failureRate(now);
	const ended = (totals: Summary["totals"]) => totals.completed + totals.failed;

	return (
		<dl className={styles.figures}>
			<Figure
				name="Files converted"
				value={formatNumber(now.completed)}
				before={describeChange(now.completed, before.completed)}
			/>
			{!hidePeople && (
				<Figure
					name="People who converted"
					value={formatNumber(now.people)}
					before={describeChange(now.people, before.people)}
				/>
			)}
			<Figure
				name="Failed"
				value={rate === null ? "-" : percent.format(rate)}
				before={shareBefore(ended(before) === 0 ? null : failureRate(before))}
			/>
			<Figure
				name="Started within 10 seconds"
				value={now.startedSoonShare === null ? "-" : percent.format(now.startedSoonShare)}
				before={shareBefore(before.startedSoonShare)}
			/>
			<Figure
				name="Data converted"
				value={formatBytes(now.inputBytes)}
				before={describeChange(now.inputBytes, before.inputBytes)}
			/>
		</dl>
	);
}

function OverTime({ data }: { data: Summary }) {
	const isHourly = data.bucket === "hour";
	const points = data.series.map(({ at, completed, failed }): Point => {
		const date = new Date(at);
		const day = fullFormat.format(date);

		return {
			label: (isHourly ? hourFormat : dayFormat).format(date),
			fullLabel: isHourly ? `${day} ${hourFormat.format(date)}` : day,
			values: [completed, failed],
		};
	});
	const title = `Files converted per ${data.bucket}`;

	return (
		<ChartFrame
			title={title}
			note={<Legend items={[{ name: "Converted" }, { name: "Failed", isBad: true }]} />}
			isEmpty={data.totals.completed + data.totals.failed === 0}
			empty={NOTHING}
			table={{
				rows: data.series,
				keyOf: ({ at }) => at,
				columns: [
					{
						name: isHourly ? "Hour" : "Day",
						cell: ({ at }) =>
							points[data.series.findIndex((one) => one.at === at)]?.fullLabel,
					},
					{
						name: "Converted",
						isNumber: true,
						cell: (row) => formatNumber(row.completed),
					},
					{ name: "Failed", isNumber: true, cell: (row) => formatNumber(row.failed) },
					{
						name: "Stopped",
						isNumber: true,
						cell: (row) => formatNumber(row.cancelled),
					},
					{ name: "People", isNumber: true, cell: (row) => formatNumber(row.people) },
				],
			}}
		>
			<TimeChart
				title={title}
				kind="columns"
				points={points}
				names={["Converted", "Failed"]}
				format={formatNumber}
			/>
		</ChartFrame>
	);
}

/** Every day of the period, with a gap where the storage was not measured. */
function storagePoints(rows: readonly { day: string; bytes: number }[]): Point[] {
	const [first, last] = [rows[0], rows.at(-1)];
	if (!first || !last) return [];

	const bytes = new Map(rows.map((row) => [row.day, row.bytes]));
	const points: Point[] = [];

	for (let at = Date.parse(first.day); at <= Date.parse(last.day); at += 24 * 60 * 60_000) {
		const day = new Date(at).toISOString().slice(0, 10);
		const local = new Date(`${day}T00:00`);
		points.push({
			label: dayFormat.format(local),
			fullLabel: fullFormat.format(local),
			values: [bytes.get(day) ?? null],
		});
	}

	return points;
}

interface Scope {
	departmentId?: string | undefined;
	callerId?: string | undefined;
}

function Storage({
	range,
	departmentId,
}: {
	range: { from: string; to: string };
	departmentId: string | undefined;
}) {
	const storage = useQuery(
		trpc.usage.storage.queryOptions(
			{ ...range, ...(departmentId && { departmentId }) },
			{ placeholderData: keepPreviousData },
		),
	);

	return (
		<Loaded query={storage} what="the storage">
			{(rows) => (
				<ChartFrame
					title="Storage used per day"
					isEmpty={rows.length === 0}
					empty="No storage figures for this period. Storage is measured once a day."
					table={{
						rows,
						keyOf: ({ day }) => day,
						columns: [
							{
								name: "Day",
								cell: ({ day }) => fullFormat.format(new Date(`${day}T00:00`)),
							},
							{ name: "Size", isNumber: true, cell: (row) => formatBytes(row.bytes) },
							{
								name: "Files",
								isNumber: true,
								cell: (row) => formatNumber(row.files),
							},
						],
					}}
				>
					<TimeChart
						title="Storage used per day"
						kind="area"
						points={storagePoints(rows)}
						names={["Size"]}
						format={formatBytes}
						isBytes
					/>
				</ChartFrame>
			)}
		</Loaded>
	);
}

const pairName = ({ source, target }: { source: string; target: string }) =>
	`${formatName(source)} to ${formatName(target)}`;

function Details({ data }: { data: Summary }) {
	return (
		<>
			<ChartFrame
				title="Most used conversions"
				isEmpty={data.formats.length === 0}
				empty={NOTHING}
				table={{
					rows: data.formats,
					keyOf: pairName,
					columns: [
						{ name: "Conversion", cell: pairName },
						{ name: "Files", isNumber: true, cell: (row) => formatNumber(row.tasks) },
						{ name: "Failed", isNumber: true, cell: (row) => formatNumber(row.failed) },
					],
				}}
			>
				<BarList
					bars={data.formats.slice(0, BARS_MAX).map((row) => ({
						name: pairName(row),
						value: row.tasks,
						text: formatNumber(row.tasks),
					}))}
				/>
			</ChartFrame>
			<ChartFrame
				title="Why files failed"
				isEmpty={data.errors.length === 0}
				empty="No file failed in this period."
				table={{
					rows: data.errors,
					keyOf: ({ code }) => code,
					columns: [
						{ name: "Reason", cell: ({ code }) => explainError(code).what },
						{ name: "Files", isNumber: true, cell: (row) => formatNumber(row.tasks) },
					],
				}}
			>
				<BarList
					isBad
					bars={data.errors.map(({ code, tasks }) => ({
						name: explainError(code).what,
						value: tasks,
						text: formatNumber(tasks),
					}))}
				/>
			</ChartFrame>
			<ChartFrame
				title="Busiest hours of the week"
				isEmpty={data.busyHours.length === 0}
				empty={NOTHING}
				table={{
					rows: [...data.busyHours].sort((a, b) => b.tasks - a.tasks),
					keyOf: ({ weekday, hour }) => `${weekday} ${hour}`,
					columns: [
						{ name: "Day", cell: ({ weekday }) => weekdayName(weekday) },
						{ name: "Hour", cell: ({ hour }) => hourName(hour) },
						{ name: "Files", isNumber: true, cell: (row) => formatNumber(row.tasks) },
					],
				}}
			>
				<HourGrid title="Busiest hours of the week" hours={data.busyHours} />
			</ChartFrame>
		</>
	);
}

interface Props extends Scope {
	search: UsageSearch;
}

/** The figures and charts for everybody, one department or one person. */
export function Usage({ search, departmentId, callerId }: Props) {
	const range = rangeOf(search);
	const summary = useQuery(
		trpc.usage.summary.queryOptions(
			{
				...(range ?? { from: "", to: "" }),
				timeZone: timeZone(),
				...(departmentId && { departmentId }),
				...(callerId && { callerId }),
			},
			{ enabled: range !== undefined, placeholderData: keepPreviousData },
		),
	);

	if (!range) return <p>Choose a first and a last day.</p>;

	return (
		<Loaded query={summary} what="the usage">
			{(data) => (
				<div className={`stack-wide ${summary.isPlaceholderData ? styles.stale : ""}`}>
					<Figures
						now={data.totals}
						before={data.previous}
						hidePeople={Boolean(callerId)}
					/>
					<OverTime data={data} />
					<div className={styles.charts}>
						{!callerId && <Storage range={range} departmentId={departmentId} />}
						<Details data={data} />
					</div>
				</div>
			)}
		</Loaded>
	);
}

/** The last days for everybody, without filters. */
export function UsageGlance() {
	const summary = useQuery(
		trpc.usage.summary.queryOptions(
			{ ...(rangeOf({ period: "7d" }) ?? { from: "", to: "" }), timeZone: timeZone() },
			{ placeholderData: keepPreviousData },
		),
	);

	return (
		<Loaded query={summary} what="the usage">
			{(data) => (
				<div className="stack-wide">
					<Figures now={data.totals} before={data.previous} hidePeople={false} />
					<OverTime data={data} />
				</div>
			)}
		</Loaded>
	);
}

export const cpuTime = (millis: number): string => (millis === 0 ? "-" : formatDuration(millis));
export const failedOf = (failed: number, tasks: number): string =>
	failed === 0 ? "0" : `${formatNumber(failed)} (${percent.format(failed / tasks)})`;
export const fileCount = (value: number): string => count(value, "file");
