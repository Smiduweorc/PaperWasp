import { type PointerEvent, useState } from "react";
import styles from "./Chart.module.css";
import { labelledPlaces, ticks } from "./scale";
import { useWidth } from "./useWidth";

export interface Point {
	label: string;
	/** The same moment in full, for the readout. */
	fullLabel: string;
	/** From the baseline up. Null where nothing was measured. */
	values: readonly (number | null)[];
}

interface Props {
	title: string;
	kind: "columns" | "area";
	points: readonly Point[];
	/** One for each value; the second one is drawn in the colour of failures. */
	names: readonly string[];
	format: (value: number) => string;
	isBytes?: boolean;
}

const HEIGHT = 200;
const TOP = 8;
const BOTTOM = 24;
const LEFT = 56;
const COLUMN_MAX = 24;
const LABEL_WIDTH = 64;
const PLOT = HEIGHT - TOP - BOTTOM;
/** A failure among thousands still has to be seen. */
const FAILED_HEIGHT_MIN = 3;
/** Closer than this, the points would hide the line. */
const POINT_WIDTH_MIN = 6;

interface Geometry {
	slot: number;
	xOf: (index: number) => number;
	yOf: (value: number) => number;
}

function Columns({ points, slot, xOf, yOf }: { points: readonly Point[] } & Geometry) {
	const width = Math.min(COLUMN_MAX, Math.max(1, slot - Math.min(2, slot * 0.3)));

	return points.map(({ fullLabel, values }, index) => {
		let base = 0;

		return values.map((value, series) => {
			if (!value) return null;
			const bottom = yOf(base) - (base > 0 ? 2 : 0);
			base += value;
			const height = Math.max(series === 0 ? 1 : FAILED_HEIGHT_MIN, bottom - yOf(base));

			return (
				<rect
					key={`${fullLabel} ${series === 0 ? "good" : "bad"}`}
					x={xOf(index) - width / 2}
					y={bottom - height}
					width={width}
					height={height}
					rx={Math.min(2, width / 4)}
					className={series === 0 ? styles.good : styles.bad}
				/>
			);
		});
	});
}

/** Days without a measurement leave a gap instead of a made-up line. */
function Area({ points, slot, xOf, yOf }: { points: readonly Point[] } & Geometry) {
	const runs: { x: number; y: number }[][] = [[]];
	points.forEach(({ values: [value] }, index) => {
		if (value === null || value === undefined) runs.push([]);
		else runs.at(-1)?.push({ x: xOf(index), y: yOf(value) });
	});

	return runs
		.filter((run) => run.length > 0)
		.map((run) => {
			const line = run.map(({ x, y }) => `${x} ${y}`).join("L");
			const [first, last] = [run[0], run.at(-1)];
			if (!first || !last) return null;

			return (
				<g key={first.x}>
					<path
						d={`M${first.x} ${yOf(0)}L${line}L${last.x} ${yOf(0)}z`}
						className={styles.wash}
					/>
					<path d={`M${line}`} className={styles.line} />
					{(slot < POINT_WIDTH_MIN ? [last] : run).map(({ x, y }) => (
						<circle key={x} cx={x} cy={y} r="3" className={styles.dot} />
					))}
				</g>
			);
		});
}

function Axes({
	marks,
	width,
	points,
	format,
	xOf,
	yOf,
}: Omit<Props, "kind" | "names" | "title"> & Geometry & { marks: number[]; width: number }) {
	return (
		<g className={styles.axis}>
			{marks.map((mark) => (
				<g key={mark}>
					<path d={`M${LEFT} ${yOf(mark)}H${width}`} />
					<text x={LEFT - 8} y={yOf(mark) + 4} textAnchor="end">
						{format(mark)}
					</text>
				</g>
			))}
			{labelledPlaces(points.length, width - LEFT, LABEL_WIDTH).map((index) => (
				<text
					key={index}
					x={index > 0 && xOf(index) + LABEL_WIDTH / 2 > width ? width : xOf(index)}
					y={HEIGHT - 6}
					textAnchor={
						index === 0
							? "start"
							: xOf(index) + LABEL_WIDTH / 2 > width
								? "end"
								: "middle"
					}
				>
					{points[index]?.label}
				</text>
			))}
		</g>
	);
}

const readout = ({ fullLabel, values }: Point, names: readonly string[], format: Props["format"]) =>
	`${fullLabel}: ${values
		.map((value, i) =>
			value === null
				? "not measured"
				: `${format(value)}${names.length > 1 ? ` ${names[i]?.toLowerCase()}` : ""}`,
		)
		.join(", ")}`;

/** Something over time. The pointer or the arrow keys read out one moment. */
export function TimeChart(props: Props) {
	const { title, kind, points, names, format, isBytes = false } = props;
	const [measure, width] = useWidth();
	const [at, setAt] = useState<number | null>(null);
	const highest = Math.max(
		0,
		...points.map(({ values }) => values.reduce<number>((sum, value) => sum + (value ?? 0), 0)),
	);
	const marks = ticks(highest, { bytes: isBytes });
	const slot = Math.max(0, width - LEFT) / points.length;
	const geometry: Geometry = {
		slot,
		xOf: (index) => LEFT + slot * (index + 0.5),
		yOf: (value) => TOP + PLOT * (1 - value / (marks.at(-1) || 1)),
	};
	const shown = at === null ? undefined : points[at];

	const point = (event: PointerEvent<SVGSVGElement>) => {
		const x = event.clientX - event.currentTarget.getBoundingClientRect().left - LEFT;
		setAt(Math.min(points.length - 1, Math.max(0, Math.floor(x / slot))));
	};

	return (
		<div ref={measure} className={styles.chart}>
			<p className={styles.readout} aria-hidden="true">
				{shown ? readout(shown, names, format) : " "}
			</p>
			{/* The slider moves the line and tells a screen reader the numbers. */}
			<input
				type="range"
				className={styles.slider}
				min={0}
				max={points.length - 1}
				value={at ?? points.length - 1}
				aria-label={`${title}: choose a moment`}
				aria-valuetext={readout(
					points[at ?? points.length - 1] ?? { label: "", fullLabel: "", values: [] },
					names,
					format,
				)}
				onChange={({ target }) => setAt(target.valueAsNumber)}
				onFocus={() => setAt(at ?? points.length - 1)}
				onBlur={() => setAt(null)}
			/>
			<svg
				width={width}
				height={HEIGHT}
				className={styles.plot}
				aria-hidden="true"
				onPointerMove={point}
				onPointerDown={point}
				onPointerLeave={() => setAt(null)}
			>
				<Axes {...props} {...geometry} marks={marks} width={width} />
				{at !== null && (
					<path
						d={`M${geometry.xOf(at)} ${TOP}V${TOP + PLOT}`}
						className={styles.cross}
					/>
				)}
				{kind === "columns" ? (
					<Columns points={points} {...geometry} />
				) : (
					<Area points={points} {...geometry} />
				)}
			</svg>
		</div>
	);
}
