import { stringifySetCookie } from "cookie";
import { buildTokenCookie, clearTokenCookie } from "lacewing";
import { ACCESS_TOKEN_SECONDS } from "../auth/lifetimes";
import type { IssuedSession } from "../auth/sessions";
import { env } from "../config/env";
import { generateCsrfToken } from "./csrf";

export const ACCESS_COOKIE = "access_token";
export const REFRESH_COOKIE = "refresh_token";
/** Not httpOnly, because the page reads it for the CSRF check. */
export const CSRF_COOKIE = "csrf_token";

/**
 * lacewing's buildTokenCookie always sets httpOnly, Secure and SameSite. A browser finds a cookie
 * by name, domain and path, so signing out has to use the same domain as signing in.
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
		// Not httpOnly, because the page has to read it.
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

/** Max-Age=0 deletes them at once. */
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
