import { randomBytes, timingSafeEqual } from "node:crypto";

/** A double-submit CSRF token: sent as a cookie, echoed by the page in a header. */
export function generateCsrfToken(): string {
	return randomBytes(32).toString("base64url");
}

export function csrfTokensMatch(cookie: string | undefined, header: string | undefined): boolean {
	if (!cookie || !header) return false;

	const a = Buffer.from(cookie);
	const b = Buffer.from(header);

	// The length is not secret.
	if (a.length !== b.length) return false;

	return timingSafeEqual(a, b);
}
