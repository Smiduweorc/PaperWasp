import styles from "./Cell.module.css";

export type CellState = "waiting" | "working" | "done" | "failed" | "stopped";

/** A flat-topped comb cell, as in the logo, 20 by 18. */
const HEXAGON = "M5.5 1.5h9L19 9l-4.5 7.5h-9L1 9z";
const MARKS: Record<CellState, string> = {
	waiting: "M6 12l5-6M9 13l5-6",
	working: "M5.5 9h9",
	done: "M6 9.2l2.8 2.8L14 6.5",
	failed: "M7.2 6.2l5.6 5.6M12.8 6.2l-5.6 5.6",
	stopped: "M7 9h6",
};

/** One status mark for the whole product. The word stands beside it, always. */
export function Cell({ state }: { state: CellState }) {
	return (
		<svg
			className={`${styles.cell} ${styles[state]}`}
			viewBox="0 0 20 18"
			width="20"
			height="18"
			aria-hidden="true"
		>
			<path className={styles.shape} d={HEXAGON} />
			<path className={styles.mark} d={MARKS[state]} />
		</svg>
	);
}
