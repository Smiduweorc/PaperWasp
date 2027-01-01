import { type RawSearch, readChoice, readOffset } from "../search";

export const PERIODS = ["today", "7d", "30d", "90d", "own"] as const;
export type PeriodName = (typeof PERIODS)[number];
export const PEOPLE_SORTS = ["tasks", "failed", "inputBytes", "cpuMillis"] as const;
export type PeopleSort = (typeof PEOPLE_SORTS)[number];

export interface UsageSearch {
	period?: PeriodName | undefined;
	/** Days as YYYY-MM-DD, for period "own". Both are included. */
	from?: string | undefined;
	to?: string | undefined;
	sort?: PeopleSort | undefined;
	offset?: number | undefined;
}

const DAYS: Record<Exclude<PeriodName, "own">, number> = {
	today: 1,
	"7d": 7,
	"30d": 30,
	"90d": 90,
};
const HOUR_MS = 60 * 60_000;

const readDay = (value: unknown) =>
	typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) && !Number.isNaN(Date.parse(value))
		? value
		: undefined;

export function readUsageSearch(raw: RawSearch): UsageSearch {
	return {
		period: readChoice(raw.period, PERIODS),
		from: readDay(raw.from),
		to: readDay(raw.to),
		sort: readChoice(raw.sort, PEOPLE_SORTS),
		offset: readOffset(raw.offset),
	};
}

/** Midnight here, `days` later. Counted in calendar days, which are not all 24 hours long. */
const dayStart = (date: Date, days: number) =>
	new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

const localDay = (day: string, days: number) => {
	const [year = 0, month = 1, date = 1] = day.split("-").map(Number);

	return new Date(year, month - 1, date + days);
};

/**
 * Ends at the full hour after now, so that the period before it has the same length and the
 * question stays the same for an hour. Undefined while an own range is not complete.
 */
export function rangeOf(
	{ period = "30d", from, to }: UsageSearch,
	now = new Date(),
): { from: string; to: string } | undefined {
	if (period === "own") {
		if (!from || !to || from > to) return undefined;

		return { from: localDay(from, 0).toISOString(), to: localDay(to, 1).toISOString() };
	}

	const end = new Date(Math.ceil((now.getTime() + 1) / HOUR_MS) * HOUR_MS);

	return { from: dayStart(now, 1 - DAYS[period]).toISOString(), to: end.toISOString() };
}

export const timeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
