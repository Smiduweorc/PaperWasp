import { stringifySetCookie } from "cookie";
import { buildTokenCookie, clearTokenCookie } from "lacewing";
import { ACCESS_TOKEN_SECONDS } from "../auth/lifetimes";
import type { IssuedSession } from "../auth/sessions";
import { env } from "../config/env";
import { generateCsrfToken } from "./csrf";

export const ACCESS_COOKIE = "access_token";
export const REFRESH_COOKIE = "refresh_token";
/** Not httpOnly - the double-submit CSRF check needs the page to read it. */
export const CSRF_COOKIE = "csrf_token";

/**
 * The token cookies come from lacewing's buildTokenCookie, where httpOnly,
 * Secure and SameSite are not options but facts: there is no way to emit a
 * weaker cookie, which is why this template has no COOKIE_SECURE switch.
 * JavaScript in the page cannot read the tokens, so an XSS bug cannot walk
 * off with the session - and the React app is never handed a token to lose.
 *
 * Browsers treat http://localhost as a secure context, so Secure cookies
 * work unchanged in dev.
 *
 * COOKIE_DOMAIN is host-only when unset, and config/env.ts says when to set it.
 * The clear path passes the same value: a cookie is identified by name, domain
 * and path together, so a logout that omits the domain expires a cookie the
 * browser does not have.
 */
const SAME_SITE = env.COOKIE_SAME_SITE === "strict" ? "Strict" : "Lax";

/** Both token cookies, and a new CSRF token that the page reads and echoes in a header. */
export function cookiesForSession(session: IssuedSession): string[] {
	const secondsLeft = Math.max(1, Math.floor((session.expiresAt.getTime() - Date.now()) / 1000));

	return [
		buildTokenCookie(session.accessToken, {
			name: ACCESS_COOKIE,
			sameSite: SAME_SITE,
			domain: env.COOKIE_DOMAIN,
			maxAgeSeconds: ACCESS_TOKEN_SECONDS,
		}),
		buildTokenCookie(session.refreshToken, {
			name: REFRESH_COOKIE,
			sameSite: SAME_SITE,
			domain: env.COOKIE_DOMAIN,
			maxAgeSeconds: secondsLeft,
		}),
		// Not httpOnly, because the page has to read it. On its own it proves nothing.
		stringifySetCookie({
			name: CSRF_COOKIE,
			value: generateCsrfToken(),
			httpOnly: false,
			secure: true,
			sameSite: env.COOKIE_SAME_SITE,
			path: "/",
			domain: env.COOKIE_DOMAIN,
			maxAge: secondsLeft,
		}),
	];
}

/** Max-Age=0 tells the browser to drop them now, rather than trusting it to forget. */
export function clearedCookies(): string[] {
	const headers = new Headers();
	clearTokenCookie(headers, { name: ACCESS_COOKIE, domain: env.COOKIE_DOMAIN });
	clearTokenCookie(headers, { name: REFRESH_COOKIE, domain: env.COOKIE_DOMAIN });

	return [
		...headers.getSetCookie(),
		stringifySetCookie({
			name: CSRF_COOKIE,
			value: "",
			httpOnly: false,
			secure: true,
			sameSite: env.COOKIE_SAME_SITE,
			path: "/",
			domain: env.COOKIE_DOMAIN,
			maxAge: 0,
		}),
	];
}
