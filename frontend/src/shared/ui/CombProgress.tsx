import styles from "./CombProgress.module.css";
import { CELL, COLUMN, ROW } from "./combLayout";

const CELLS = Array.from({ length: 10 }, (_, index) => index);
const WIDTH = (CELLS.length - 1) * COLUMN + 14;

function Strip({ stateOf }: { stateOf: (cell: number) => string | undefined }) {
	return (
		<svg
			viewBox={`-1 -1 ${WIDTH + 2} ${ROW * 1.5 + 1}`}
			width={WIDTH + 2}
			height={ROW * 1.5 + 1}
			aria-hidden="true"
		>
			{CELLS.map((cell) => (
				<path
					key={cell}
					d={CELL}
					transform={`translate(${cell * COLUMN} ${(cell % 2) * (ROW / 2)})`}
					className={stateOf(cell)}
				/>
			))}
		</svg>
	);
}

interface Props {
	/** What is on its way, for a screen reader. */
	label: string;
	/** From 0 to 100. */
	percent: number;
}

/** How far one file or upload is: a row of comb cells, and the number beside it. */
export function CombProgress({ label, percent }: Props) {
	const value = Math.min(100, Math.max(0, Math.floor(percent)));
	const full = Math.floor(value / CELLS.length);

	return (
		<span
			className={styles.progress}
			role="progressbar"
			aria-label={label}
			aria-valuemin={0}
			aria-valuemax={100}
			aria-valuenow={value}
		>
			<Strip
				stateOf={(cell) =>
					cell < full ? styles.full : cell === full ? styles.filling : undefined
				}
			/>
			<span className="number">{value}%</span>
		</span>
	);
}

/** For what has no percentage. Stands still for people who want less motion. */
export const CombLoading = () => (
	<span className={styles.loading}>
		<Strip stateOf={() => undefined} />
	</span>
);
