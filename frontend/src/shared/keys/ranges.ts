/** People separate addresses with lines, commas or spaces. */
export const readRanges = (text: string): string[] => [
	...new Set(text.split(/[\s,;]+/).filter(Boolean)),
];

export type KeyState = "working" | "expired" | "revoked";

export function keyState(
	{ revokedAt, expiresAt }: { revokedAt: string | null; expiresAt: string },
	now = Date.now(),
): KeyState {
	if (revokedAt) return "revoked";

	return Date.parse(expiresAt) <= now ? "expired" : "working";
}

/** A person's or a program's key never gets these; they need somebody with codes. */
export const NOT_FOR_KEYS: readonly string[] = [
	"files.open_others",
	"department.members",
	"department.overrides",
	"department.service_accounts",
	"department.webhooks",
];

const SOON_MS = 14 * 24 * 60 * 60_000;

/** Time to replace it, before the programs that use it stop working. */
export const endsSoon = (expiresAt: string, now = Date.now()): boolean =>
	Date.parse(expiresAt) - now < SOON_MS;
