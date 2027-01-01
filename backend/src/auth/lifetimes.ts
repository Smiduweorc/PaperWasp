import { env } from "../config/env";

export const ACCESS_TOKEN_SECONDS = env.ACCESS_TOKEN_MINUTES * 60;
/** How far two servers' clocks may differ before a token is refused. */
export const ACCESS_TOKEN_LEEWAY_SECONDS = 5;
export const SESSION_SECONDS = env.SESSION_HOURS * 60 * 60;

/** Two tabs can send the same refresh token at once. Later than this, it was copied. */
export const REFRESH_OVERLAP_MS = 10_000;
/** How recent both codes must be to use a protected permission. */
export const CONFIRMED_FOR_MS = 5 * 60_000;
export const CODE_LIFETIME_MS = 10 * 60_000;
