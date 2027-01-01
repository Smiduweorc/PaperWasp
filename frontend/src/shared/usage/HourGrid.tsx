import { type PointerEvent, useState } from "react";
import { count } from "../format";
import styles from "./Chart.module.css";
import { useWidth } from "./useWidth";

export interface HourCount {
	/** 1 is Monday. */
	weekday: number;
	hour: number;
	tasks: number;
}

const dayName = new Intl.DateTimeFormat(undefined, { weekday: "long", timeZone: "UTC" });
const shortDayName = new Intl.DateTimeFormat(undefined, { weekday: "short", timeZone: "UTC" });
/** 5 January 1970 was a Monday. */
const dateOf = (weekday: number) => new Date(Date.UTC(1970, 0, 4 + weekday));
export const weekdayName = (weekday: number): string => dayName.format(dateOf(weekday));
export const hourName = (hour: number): string => `${String(hour).padStart(2, "0")}:00`;

const DAYS = [1, 2, 3, 4, 5, 6, 7];
const LEFT = 40;
const ROW = 20;
const TOP = 18;
/** Steps of one colour; an hour without conversions stays empty. */
const STRENGTHS = [0.2, 0.4, 0.6, 0.8, 1];

function strengthOf(tasks: number, highest: number): number {
	return STRENGTHS[Math.ceil((tasks / highest) * STRENGTHS.length) - 1] ?? 0;
}

function Key({ highest }: { highest: number }) {
	return (
		<p className={styles.key}>
			none
			<svg width={STRENGTHS.length * 16} height="12" aria-hidden="true">
				{STRENGTHS.map((strength, index) => (
					<rect
						key={strength}
						x={index * 16}
						width="14"
						height="12"
						rx="2"
						fillOpacity={strength}
						className={styles.good}
					/>
				))}
			</svg>
			{count(highest, "conversion")}
		</p>
	);
}

/** The week as a grid of hours. The darker, the more conversions began in that hour. */
function Axes({ slot }: { slot: number }) {
	return (
		<g className={styles.axis}>
			{[0, 6, 12, 18].map((hour) => (
				<text key={hour} x={LEFT + slot * hour} y={11}>
					{hourName(hour)}
				</text>
			))}
			{DAYS.map((day) => (
				<text key={day} x={LEFT - 8} y={TOP + ROW * day - 6} textAnchor="end">
					{shortDayName.format(dateOf(day))}
				</text>
			))}
		</g>
	);
}

export function HourGrid({ title, hours }: { title: string; hours: readonly HourCount[] }) {
	const [measure, width] = useWidth();
	const [at, setAt] = useState<number | null>(null);
	const slot = Math.max(0, width - LEFT) / 24;
	const tasks = new Map(hours.map((one) => [(one.weekday - 1) * 24 + one.hour, one.tasks]));
	const highest = Math.max(1, ...tasks.values());
	const describe = (place: number) =>
		`${weekdayName(Math.floor(place / 24) + 1)} ${hourName(place % 24)}: ${count(tasks.get(place) ?? 0, "conversion")}`;

	const point = (event: PointerEvent<SVGSVGElement>) => {
		const box = event.currentTarget.getBoundingClientRect();
		const hour = Math.floor((event.clientX - box.left - LEFT) / slot);
		const day = Math.floor((event.clientY - box.top - TOP) / ROW);
		setAt(hour >= 0 && hour < 24 && day >= 0 && day < 7 ? day * 24 + hour : null);
	};

	return (
		<div ref={measure} className={styles.chart}>
			<p className={styles.readout} aria-hidden="true">
				{at === null ? " " : describe(at)}
			</p>
			<input
				type="range"
				className={styles.slider}
				min={0}
				max={167}
				value={at ?? 0}
				aria-label={`${title}: choose an hour`}
				aria-valuetext={describe(at ?? 0)}
				onChange={({ target }) => setAt(target.valueAsNumber)}
				onFocus={() => setAt(at ?? 0)}
				onBlur={() => setAt(null)}
			/>
			<svg
				width={width}
				height={TOP + ROW * 7}
				className={styles.plot}
				aria-hidden="true"
				onPointerMove={point}
				onPointerDown={point}
				onPointerLeave={() => setAt(null)}
			>
				<Axes slot={slot} />
				{Array.from({ length: 168 }, (_, place) => place).map((place) => {
					const strength = strengthOf(tasks.get(place) ?? 0, highest);

					return (
						<rect
							key={place}
							x={LEFT + slot * (place % 24)}
							y={TOP + ROW * Math.floor(place / 24)}
							width={Math.max(1, slot - 2)}
							height={ROW - 2}
							rx="2"
							fillOpacity={strength || 1}
							className={`${strength ? styles.good : styles.none} ${place === at ? styles.picked : ""}`}
						/>
					);
				})}
			</svg>
			<Key highest={highest} />
		</div>
	);
}
