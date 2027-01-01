/** Readers for what stands in the address bar, where anybody can type anything. */
export type RawSearch = Record<string, unknown>;

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export const isUuid = (value: unknown): value is string =>
	typeof value === "string" && UUID.test(value);

export const readId = (value: unknown): string | undefined => (isUuid(value) ? value : undefined);

/** The router reads ?q=2024 as a number. */
export function readText(value: unknown, lengthMax = 100): string | undefined {
	if (typeof value !== "string" && typeof value !== "number") return undefined;

	return String(value).slice(0, lengthMax) || undefined;
}

export function readChoice<T extends string>(value: unknown, choices: readonly T[]): T | undefined {
	return choices.find((choice) => choice === value);
}

export function readFlag(value: unknown): true | undefined {
	return value === true || value === "true" ? true : undefined;
}

/** How many rows come before the page of a list. */
export function readOffset(value: unknown): number | undefined {
	const offset = Number(value);

	return Number.isInteger(offset) && offset > 0 && offset <= 100_000 ? offset : undefined;
}
