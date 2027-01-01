import { BlockList, isIP } from "node:net";
import { and, eq, gt, isNull, lt, or } from "drizzle-orm";
import type { Database } from "../db";
import { apiKeys, serviceAccounts, users } from "../db/schema";
import type { Logger } from "../lib/logger";
import { randomToken, sha256 } from "../lib/secrets";
import type { ServiceCaller } from "../services/context";
import { loadAccess } from "./access";
import { can } from "./permissions";

export const KEY_PREFIX = "pw_";
const SHOWN_CHARACTERS = 9;
/** Once a minute is enough to show when a key was last used. */
const LAST_USED_EVERY_MS = 60_000;

/** 256 random bits. The prefix lets secret scanners find a leaked key. */
export function newApiKey(): { key: string; prefix: string; keyHash: string } {
	const key = `${KEY_PREFIX}${randomToken()}`;

	return { key, prefix: key.slice(0, SHOWN_CHARACTERS), keyHash: sha256(key) };
}

const RANGE = /^(.+)\/(\d{1,3})$/;

/** An IPv4 address in its IPv6 form, however it is written. Undefined for any other. */
function mappedIpv4(address: string): string | undefined {
	if (isIP(address) !== 6 || address.includes("%")) return undefined;

	const { hostname } = new URL(`http://[${address}]`);
	const [, high, low] = /^\[::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})\]$/.exec(hostname) ?? [];
	if (!high || !low) return undefined;

	return [high, low]
		.map((part) => Number.parseInt(part, 16))
		.flatMap((part) => [part >> 8, part & 255])
		.join(".");
}

/** Undefined when the text is not a CIDR range. IPv4 in its IPv6 form becomes IPv4. */
export function parseRange(
	text: string,
): { address: string; bits: number; family: "ipv4" | "ipv6" } | undefined {
	const [, address = "", bitsText = ""] = RANGE.exec(text) ?? [];
	const version = isIP(address);
	const bits = Number(bitsText);
	const ipv4 = mappedIpv4(address);

	if (ipv4) {
		return bits >= 96 && bits <= 128
			? { address: ipv4, bits: bits - 96, family: "ipv4" }
			: undefined;
	}

	if (version === 0 || bits > (version === 4 ? 32 : 128)) return undefined;

	return { address, bits, family: version === 4 ? "ipv4" : "ipv6" };
}

/** Whether every address in `inner` is also in `outer`. An empty list is every address. */
export function rangesInside(inner: readonly string[], outer: readonly string[]): boolean {
	if (outer.length === 0) return true;
	if (inner.length === 0) return false;

	return inner.every((text) => {
		const one = parseRange(text);

		return outer.some((wider) => {
			const range = parseRange(wider);

			return (
				one &&
				range?.family === one.family &&
				range.bits <= one.bits &&
				inRanges(one.address, [wider])
			);
		});
	});
}

export function inRanges(address: string | null, ranges: readonly string[]): boolean {
	if (ranges.length === 0) return true;
	if (!address) return false;

	const list = new BlockList();

	for (const text of ranges) {
		const range = parseRange(text);
		if (range) list.addSubnet(range.address, range.bits, range.family);
	}

	const plain = mappedIpv4(address) ?? address;

	return isIP(plain) !== 0 && list.check(plain, isIP(plain) === 4 ? "ipv4" : "ipv6");
}

/** Null for a key that is wrong, revoked, expired, or used from an address it is not for. */
export async function verifyApiKey(
	db: Database,
	log: Logger,
	key: string,
	address: string | null,
): Promise<ServiceCaller | null> {
	const now = new Date();
	const [row] = await db
		.select({ key: apiKeys })
		.from(apiKeys)
		.leftJoin(serviceAccounts, eq(serviceAccounts.id, apiKeys.serviceAccountId))
		.leftJoin(users, eq(users.id, apiKeys.userId))
		.where(
			and(
				eq(apiKeys.keyHash, sha256(key)),
				isNull(apiKeys.revokedAt),
				gt(apiKeys.expiresAt, now),
				isNull(serviceAccounts.disabledAt),
				isNull(users.disabledAt),
			),
		);

	if (!row) return null;

	if (!inRanges(address, row.key.allowedRanges)) {
		log.warn({ event: "api_key.wrong_address", keyId: row.key.id, address }, "key refused");

		return null;
	}

	await db
		.update(apiKeys)
		.set({ lastUsedAt: now })
		.where(
			and(
				eq(apiKeys.id, row.key.id),
				or(
					isNull(apiKeys.lastUsedAt),
					lt(apiKeys.lastUsedAt, new Date(now.getTime() - LAST_USED_EVERY_MS)),
				),
			),
		);

	return callerOf(db, row.key);
}

/** A person's key never does more than the person may do at this moment. */
async function callerOf(
	db: Database,
	{ id: keyId, departmentId, permissions, userId, serviceAccountId }: typeof apiKeys.$inferSelect,
): Promise<ServiceCaller | null> {
	const caller = { keyId, departmentId, permissions, userId, serviceAccountId };

	if (!userId) return caller;

	const access = await loadAccess(db, userId);

	if (!can(access, "account.api_keys")) return null;

	// Asked apart from can(), which lets an administrator into every department.
	const isMember = access.departmentIds.includes(departmentId);

	return {
		...caller,
		permissions: permissions.filter(
			(permission) => isMember && can(access, permission, departmentId),
		),
	};
}
