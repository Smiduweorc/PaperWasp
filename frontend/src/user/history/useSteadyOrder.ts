import { type RefObject, useEffect, useState } from "react";

const LOOK_MS = 1_000;
/** A finger has no pointer that rests on the list, so touching it counts for a while. */
const TOUCHED_MS = 3_000;

/**
 * The rows in `wanted` order, but never moved while somebody points at them, uses the
 * keyboard in them or has just touched them. Rows show their new state in place until then.
 */
export function useSteadyOrder<Row extends { id: string }>(
	box: RefObject<HTMLElement | null>,
	wanted: readonly Row[],
): Row[] {
	const wantedIds = wanted.map(({ id }) => id).join();
	const [ids, setIds] = useState(wantedIds);

	useEffect(() => {
		if (ids === wantedIds) return;

		let touchedAt = 0;
		const touch = () => {
			touchedAt = Date.now();
		};
		const settle = () => {
			const isInUse =
				box.current?.matches(":hover") ||
				box.current?.querySelector(":focus-visible") ||
				Date.now() - touchedAt < TOUCHED_MS;
			if (!isInUse) setIds(wantedIds);
		};
		const timer = setInterval(settle, LOOK_MS);
		addEventListener("touchstart", touch, { passive: true });
		addEventListener("scroll", touch, { passive: true });

		return () => {
			clearInterval(timer);
			removeEventListener("touchstart", touch);
			removeEventListener("scroll", touch);
		};
	}, [box, ids, wantedIds]);

	const byId = new Map(wanted.map((row) => [row.id, row]));

	return ids.split(",").flatMap((id) => byId.get(id) ?? []);
}
