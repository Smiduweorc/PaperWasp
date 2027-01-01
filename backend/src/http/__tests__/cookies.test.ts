import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * COOKIE_DOMAIN has to be on every cookie, and signing out has to use the same one. config/env.ts
 * reads the environment at import, so each case imports the module again.
 */
async function cookiesWith(domain: string): Promise<{
	set: string[];
	cleared: string[];
}> {
	vi.resetModules();
	vi.stubEnv("COOKIE_DOMAIN", domain);

	const { cookiesForSession, clearedCookies } = await import("../cookies");

	return {
		set: cookiesForSession({
			userId: "user",
			sessionId: "session",
			accessToken: "accesstoken",
			refreshToken: "refreshtoken",
			expiresAt: new Date(Date.now() + 60_000),
		}),
		cleared: clearedCookies(),
	};
}

afterEach(() => {
	vi.unstubAllEnvs();
	vi.resetModules();
});

describe("cookie scope", () => {
	it("leaves every cookie host-only when COOKIE_DOMAIN is unset", async () => {
		const { set, cleared } = await cookiesWith("");

		expect(set).toHaveLength(3);
		expect(cleared).toHaveLength(3);
		for (const cookie of [...set, ...cleared]) {
			expect(cookie).not.toContain("Domain=");
		}
	});

	it("scopes the token and CSRF cookies to COOKIE_DOMAIN together", async () => {
		const { set, cleared } = await cookiesWith("example.com");

		expect(set).toHaveLength(3);
		expect(cleared).toHaveLength(3);
		for (const cookie of [...set, ...cleared]) {
			expect(cookie).toContain("Domain=example.com");
		}
	});

	it("treats a leading dot as the same domain, per RFC 6265", async () => {
		const { set } = await cookiesWith(".example.com");

		for (const cookie of set) {
			expect(cookie).toContain("Domain=example.com");
		}
	});
});
