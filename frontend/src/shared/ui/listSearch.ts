import { useLocation, useRouter } from "@tanstack/react-router";
import type { RawSearch } from "../search";

declare module "@tanstack/react-router" {
	interface HistoryState {
		/** The cursors of the pages before this one. */
		trail?: (string | null)[];
	}
}

const SIZE_KEY = "paperwasp.pageSize";
export const PAGE_SIZES = [25, 50, 100] as const;
/** The most the server gives at once. */
const LIMIT_MAX = 100;

export function pageSize(): number {
	const saved = Number(localStorage.getItem(SIZE_KEY));

	return PAGE_SIZES.find((size) => size === saved) ?? PAGE_SIZES[0];
}

/** One more than a page, to know whether another one follows. */
export const pageLimit = (size: number): number => Math.min(size + 1, LIMIT_MAX);

/** Changes the address. A new filter starts at the first page again. */
export function useSetSearch() {
	const router = useRouter();

	return (patch: RawSearch, { replace = false } = {}) =>
		// The two apps have different routes, so what is typed here is only the patch.
		router.navigate({
			to: ".",
			search: ((old: RawSearch) => ({ ...old, after: undefined, ...patch })) as never,
			replace,
			resetScroll: false,
		});
}

/** Pages by cursor. The address holds this page; the browser's history, the way back. */
export function usePager<Row extends { id: string }>(
	rows: readonly Row[],
	after: string | undefined,
) {
	const router = useRouter();
	const trail = useLocation({ select: ({ state }) => state.trail });
	const size = pageSize();
	const shown = rows.slice(0, size);
	const hasNext = rows.length > size || rows.length === LIMIT_MAX;
	const go = (cursor: string | null, newTrail: (string | null)[]) =>
		router.navigate({
			to: ".",
			search: ((old: RawSearch) => ({ ...old, after: cursor ?? undefined })) as never,
			state: { trail: newTrail },
		});

	return {
		shown,
		/** Unknown for somebody who came by a link to a later page. */
		from: after === undefined ? 1 : trail && trail.length * size + 1,
		next: hasNext
			? () => go(shown.at(-1)?.id ?? null, [...(trail ?? []), after ?? null])
			: null,
		previous:
			after === undefined
				? null
				: () => go(trail?.at(-1) ?? null, (trail ?? []).slice(0, -1)),
		isDeepLink: after !== undefined && !trail?.length,
		setSize(value: number) {
			localStorage.setItem(SIZE_KEY, String(value));
			void go(null, []);
		},
		size,
	};
}

/** Pages of a list that is here as a whole. The address holds how many rows come before. */
export function useOffsetPager<Row>(rows: readonly Row[], offset: number, key: "files") {
	const router = useRouter();
	const size = pageSize();
	const start = Math.min(offset, Math.max(0, rows.length - 1));
	const go = (to: number) =>
		router.navigate({
			to: ".",
			search: ((old: RawSearch) => ({ ...old, [key]: to || undefined })) as never,
			resetScroll: false,
		});

	return {
		shown: rows.slice(start, start + size),
		from: start + 1,
		next: start + size < rows.length ? () => go(start + size) : null,
		previous: start > 0 ? () => go(Math.max(0, start - size)) : null,
		isDeepLink: false,
		setSize(value: number) {
			localStorage.setItem(SIZE_KEY, String(value));
			void go(0);
		},
		size,
	};
}
