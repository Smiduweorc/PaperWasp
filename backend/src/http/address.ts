import { env } from "../config/env";

/** Set by us on every request, so whatever a client sends under this name is replaced. */
export const ADDRESS_HEADER = "x-paperwasp-address";

/**
 * With proxies in front, the caller's address is as many entries from the right of
 * X-Forwarded-For as there are proxies we trust. Everything further left can be made up.
 */
export function clientAddress(
	forwardedFor: string | null,
	socketAddress: string | undefined,
	trustedHops = env.TRUSTED_PROXY_HOPS,
): string | null {
	if (trustedHops === 0) return socketAddress ?? null;

	const entries = (forwardedFor ?? "").split(",").map((entry) => entry.trim());

	return entries.at(-trustedHops) || null;
}
