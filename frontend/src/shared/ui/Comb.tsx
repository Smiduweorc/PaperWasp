import { useId } from "react";
import styles from "./Comb.module.css";
import { CELL, type CombCounts, layOut } from "./combLayout";

interface Props {
	counts: CombCounts;
	label: string;
	isRunning: boolean;
	/** Set when it finished while the page was open: plays one short ripple. */
	hasJustFinished?: boolean;
}

/** How far a batch is, one cell per file: the comb of the logo, filled as files finish. */
export function Comb({ counts, label, isRunning, hasJustFinished = false }: Props) {
	const hatch = useId();
	const { cells, width, height, filesPerCell } = layOut(counts);
	const progress = isRunning && {
		role: "progressbar",
		"aria-valuemin": 0,
		"aria-valuemax": counts.total,
		"aria-valuenow": counts.done + counts.failed + counts.stopped,
		"aria-valuetext": label,
	};

	return (
		<figure className={styles.comb}>
			<svg
				viewBox={`-1 -1 ${width + 2} ${height + 2}`}
				width={(width + 2) * 1.5}
				height={(height + 2) * 1.5}
				className={hasJustFinished ? styles.ripple : undefined}
				role="img"
				aria-label={isRunning ? "Files converted" : label}
				{...progress}
			>
				<defs>
					<pattern
						id={hatch}
						width="3"
						height="3"
						patternUnits="userSpaceOnUse"
						patternTransform="rotate(35)"
					>
						<path d="M0 0v3" className={styles.hatch} />
					</pattern>
				</defs>
				{cells.map(({ x, y, state, wave }) => (
					<path
						key={`${x} ${y}`}
						d={CELL}
						transform={`translate(${x} ${y})`}
						className={styles[state]}
						data-wave={wave}
						fill={state === "waiting" ? `url(#${hatch})` : undefined}
					/>
				))}
			</svg>
			{filesPerCell > 1 && (
				<figcaption className="muted small">One cell is {filesPerCell} files.</figcaption>
			)}
		</figure>
	);
}
