import { parseBearer, readTokenCookie } from "lacewing";
import { loadActor } from "../auth/access";
import { KEY_PREFIX, verifyApiKey } from "../auth/apiKeys";
import { verifyAccessToken } from "../auth/jwt";
import { isAdministrator } from "../auth/permissions";
import type { Surface } from "../config/surface";
import type { Database } from "../db";
import type { Scope } from "../db/scope";
import type { Logger } from "../lib/logger";
import type { Actor, ServiceCaller } from "../services/context";
import { ADDRESS_HEADER } from "./address";
import { ACCESS_COOKIE, CSRF_COOKIE, REFRESH_COOKIE } from "./cookies";

/**
 * Where the actor's token came from. Only a cookie needs the CSRF check, because browsers attach it
 * by themselves. "direct" is for tests.
 */
export type ActorSource = "cookie" | "bearer" | "direct";

/** What both tRPC (trpc/context.ts) and the REST routes (rest/context.ts) read from a request. */
export interface RequestAuth {
	actor: Actor | null;
	/** Set when the bearer token was an API key. */
	service: ServiceCaller | null;
	address: string | null;
	actorSource: ActorSource | null;
	/** Only refresh and logout look at this. */
	refreshToken: string | undefined;
	/** The two halves of the double-submit pair; see http/csrf.ts. */
	csrf: { cookie: string | undefined; header: string | undefined };
}

/** What the database may show this caller. See db/scope.ts. */
export function scopeOf({ actor, service }: Pick<RequestAuth, "actor" | "service">): Scope {
	if (service) return [service.departmentId];
	if (!actor) return [];

	return isAdministrator(actor.access) ? "*" : actor.access.departmentIds;
}

/** An API key, told from an access token by its prefix. */
function apiKeyIn(req: Request): string | undefined {
	const [, token] = /^Bearer (\S+)$/i.exec(req.headers.get("authorization") ?? "") ?? [];

	return token?.startsWith(KEY_PREFIX) ? token : undefined;
}

/**
 * Reads the access token from the cookie, or else from a bearer header.
 *
 * A refused token means "anonymous" here (auth/jwt.ts logs why), and the route decides whether that
 * is a 401. A browser with an expired access token still has to reach session.refresh.
 */
export async function resolveRequestAuth(
	db: Database,
	req: Request,
	log: Logger,
	surface: Surface,
): Promise<RequestAuth> {
	const cookie = readTokenCookie(req, ACCESS_COOKIE);
	const address = req.headers.get(ADDRESS_HEADER) || null;
	const key = cookie ? undefined : apiKeyIn(req);

	if (key) {
		return {
			actor: null,
			service: await verifyApiKey(db, log, key, address),
			address,
			actorSource: null,
			refreshToken: undefined,
			csrf: { cookie: undefined, header: undefined },
		};
	}

	const identity = await verifyAccessToken(
		db,
		log,
		() => cookie ?? (req.headers.has("authorization") ? parseBearer(req) : undefined),
	);
	const actor = identity && (await loadActor(db, identity, surface));

	return {
		actor,
		service: null,
		address,
		actorSource: actor && (cookie ? "cookie" : "bearer"),
		// readTokenCookie refuses a name that appears twice. An attacker who can set a cookie on
		// this domain could otherwise add a second csrf_token whose value they know.
		refreshToken: readTokenCookie(req, REFRESH_COOKIE),
		csrf: {
			cookie: readTokenCookie(req, CSRF_COOKIE),
			header: req.headers.get("x-csrf-token") ?? undefined,
		},
	};
}
