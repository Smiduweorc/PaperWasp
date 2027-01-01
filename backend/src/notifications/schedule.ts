const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

const RETRY_DELAYS_MS = [5 * SECOND, 5 * MINUTE, 30 * MINUTE, 2 * HOUR, 10 * HOUR];
const RETRY_AFTER_MAX_MS = 10 * HOUR;
/** Up to a fifth later, so that deliveries that failed together do not return together. */
const JITTER = 0.2;

export const ATTEMPTS_MAX = RETRY_DELAYS_MS.length + 1;

/** How long a Retry-After header asks to wait: seconds or an HTTP date. */
export function parseRetryAfterMs(value: string | null, now: Date): number {
	if (!value) return 0;
	if (/^\d{1,9}(\.\d+)?$/.test(value)) return Math.ceil(Number(value) * SECOND);

	const at = Date.parse(value);

	return Number.isNaN(at) ? 0 : Math.max(0, at - now.getTime());
}

/** When to try again after failed attempt number `attempt`, or null after the last one. */
export function nextAttemptAt(
	attempt: number,
	retryAfterMs: number,
	now: Date,
	random: () => number = Math.random,
): Date | null {
	const delay = RETRY_DELAYS_MS[attempt - 1];

	if (delay === undefined) return null;

	const wait = Math.max(delay, Math.min(retryAfterMs, RETRY_AFTER_MAX_MS));

	return new Date(now.getTime() + Math.round(wait * (1 + JITTER * random())));
}
