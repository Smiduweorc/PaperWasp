const DAY_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;
const MINUTE_MS = 60_000;

const dayFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const dayYearFormat = new Intl.DateTimeFormat(undefined, {
	day: "numeric",
	month: "short",
	year: "numeric",
});
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const exactFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "long" });
const numberFormat = new Intl.NumberFormat();
const listFormat = new Intl.ListFormat(undefined, { type: "conjunction" });

export const formatNumber = (value: number): string => numberFormat.format(value);
export const formatList = (items: readonly string[]): string => listFormat.format(items);

/** "31 Jan 2027", for a day on which something ends. */
export const formatDay = (date: Date): string => dayYearFormat.format(date);

/** With seconds and time zone, for tooltips. See ui/Time. */
export const formatExact = (iso: string): string => exactFormat.format(new Date(iso));

const startOfDay = (date: Date): number =>
	new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** "today 14:02", "yesterday 09:10", "3 Dec 09:10", "3 Dec 2025". */
export function formatMoment(iso: string, now = new Date()): string {
	const date = new Date(iso);
	// Rounded, because a day with a clock change is not 24 hours long.
	const days = Math.round((startOfDay(date) - startOfDay(now)) / DAY_MS);
	const time = timeFormat.format(date);

	if (days === 0) return `today ${time}`;
	if (days === -1) return `yesterday ${time}`;
	if (days === 1) return `tomorrow ${time}`;
	if (date.getFullYear() === now.getFullYear()) return `${dayFormat.format(date)} ${time}`;

	return dayYearFormat.format(date);
}

export function count(value: number, one: string, many = `${one}s`): string {
	return `${formatNumber(value)} ${value === 1 ? one : many}`;
}

export function formatDuration(ms: number): string {
	if (ms < MINUTE_MS) return count(Math.max(1, Math.round(ms / 1000)), "second");
	if (ms < HOUR_MS) return count(Math.round(ms / MINUTE_MS), "minute");
	if (ms < 2 * DAY_MS) return count(Math.round(ms / HOUR_MS), "hour");

	return count(Math.round(ms / DAY_MS), "day");
}

export const formatHours = (hours: number): string => formatDuration(hours * HOUR_MS);

/** How long something is still there, or that it is gone. */
export function formatRemaining(iso: string, now = Date.now()): string {
	const left = Date.parse(iso) - now;

	return left <= 0 ? "expired" : `${formatDuration(left)} left`;
}

const UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/** Powers of 1024, like the limits the server sets. */
export function formatBytes(bytes: number): string {
	const step = bytes < 1 ? 0 : Math.min(UNITS.length - 1, Math.floor(Math.log2(bytes) / 10));
	const value = bytes / 1024 ** step;
	const digits = step === 0 || value >= 100 ? 0 : 1;

	return `${numberFormat.format(Number(value.toFixed(digits)))} ${UNITS[step]}`;
}
