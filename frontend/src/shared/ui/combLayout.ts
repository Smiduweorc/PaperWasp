export interface CombCounts {
	total: number;
	done: number;
	failed: number;
	stopped: number;
}
type State = "done" | "failed" | "stopped" | "waiting";

const CELLS_MAX = 240;
/** One cell, 14 by 13. */
export const CELL = "M4 0h6l4 6.5L10 13H4L0 6.5z";
/** Distance between columns and between the cells of a column. */
export const COLUMN = 11;
export const ROW = 14;

/**
 * Rounds a part up to a whole cell, so that one failure among thousands still shows; what is
 * left over goes to the files that wait, or to the finished ones when none do.
 */
function cellStates({ total, done, failed, stopped }: CombCounts, filesPerCell: number): State[] {
	const size = Math.ceil(total / filesPerCell);
	const failedCells = Math.ceil(failed / filesPerCell);
	const stoppedCells = Math.min(Math.ceil(stopped / filesPerCell), size - failedCells);
	const room = size - failedCells - stoppedCells;
	const allEnded = done + failed + stopped >= total;
	const doneCells = allEnded ? room : Math.min(Math.floor(done / filesPerCell), room);

	return [
		...Array<State>(doneCells).fill("done"),
		...Array<State>(failedCells).fill("failed"),
		...Array<State>(stoppedCells).fill("stopped"),
		...Array<State>(room - doneCells).fill("waiting"),
	];
}

/** Fills columns from the left, every second one half a cell lower, as wasps do. */
export function layOut(counts: CombCounts) {
	const filesPerCell = Math.ceil(counts.total / CELLS_MAX);
	const states = cellStates(counts, filesPerCell);
	const rows = Math.min(states.length, states.length <= 12 ? 2 : states.length <= 60 ? 4 : 6);
	const columns = Math.ceil(states.length / rows);
	const last = Math.max(1, columns - 1);

	return {
		filesPerCell,
		width: (columns - 1) * COLUMN + 14,
		height: (rows - 1) * ROW + 13 + (columns > 1 ? ROW / 2 : 0),
		cells: states.map((state, index) => {
			const column = Math.floor(index / rows);

			return {
				state,
				/** When the ripple reaches it, 0 to 7: it starts at the cell that was filled last. */
				wave: Math.round(((columns - 1 - column) / last) * 7),
				x: column * COLUMN,
				y: (index % rows) * ROW + (column % 2) * (ROW / 2),
			};
		}),
	};
}
