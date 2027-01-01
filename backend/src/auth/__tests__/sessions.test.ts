import { eq, sql } from "drizzle-orm";
import { unsafeDecode } from "lacewing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDatabase } from "../../db";
import {
	auditEvents,
	codeChallenges,
	refreshTokens,
	revokedTokens,
	sessions,
} from "../../db/schema";
import { sha256 } from "../../lib/secrets";
import { recordingLogger } from "../../test/log";
import { appCode, Browser, World } from "../../test/world";
import { deleteExpired } from "../cleanup";
import { verifyAccessToken } from "../jwt";

const ADA = "ada@example.com";
const MINUTE = 60_000;

/** Moves only the clock, so the database driver's timers keep working. */
function later(ms: number): void {
	vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + ms });
}

let world: World;

beforeEach(async () => {
	world = await World.create();
	await world.person(ADA);
});
afterEach(() => void vi.useRealTimers());

const meStatus = async (browser: Browser) => (await browser.get("account.me")).status;
const accessToken = (browser: Browser) => browser.cookies.get("access_token") ?? "";

describe("signing in", () => {
	it("answers the same for an unknown address, and mails nobody", async () => {
		const reply = await new Browser(world).call("session.start", {
			email: "nobody@example.com",
			method: "email",
		});

		expect(reply.status).toBe(200);
		expect(Object.keys(reply.data)).toEqual(["challengeId"]);
		expect(world.mails).toEqual([]);
	});

	it("stores neither the code nor the tokens", async () => {
		const browser = new Browser(world);
		const { challengeId } = await browser.ok("session.start", { email: ADA, method: "email" });
		const code = world.mailedCode(ADA);
		const [challenge] = await world.db.select().from(codeChallenges);

		expect(code).toMatch(/^\d{8}$/);
		expect(JSON.stringify(challenge)).not.toContain(code);
		// A plain hash of eight digits could be reversed by trying them all.
		expect(challenge?.codeHash).not.toBe(sha256(code));

		await browser.ok("session.finish", { challengeId, code });
		const [token] = await world.db.select().from(refreshTokens);

		expect(token?.tokenHash).toBe(sha256(browser.cookies.get("refresh_token") ?? ""));
	});

	it("accepts a code once", async () => {
		const browser = new Browser(world);
		const { challengeId } = await browser.ok("session.start", { email: ADA, method: "email" });
		const code = world.mailedCode(ADA);

		await browser.ok("session.finish", { challengeId, code });
		expect((await browser.call("session.finish", { challengeId, code })).status).toBe(401);
	});

	it("refuses the right code after five wrong ones", async () => {
		const browser = new Browser(world);
		const { challengeId } = await browser.ok("session.start", { email: ADA, method: "email" });
		const code = world.mailedCode(ADA);
		const wrong = code === "00000000" ? "11111111" : "00000000";

		for (let i = 0; i < 5; i++)
			await browser.call("session.finish", { challengeId, code: wrong });

		expect((await browser.call("session.finish", { challengeId, code })).status).toBe(401);
	});

	it("refuses a code after ten minutes", async () => {
		const browser = new Browser(world);
		const { challengeId } = await browser.ok("session.start", { email: ADA, method: "email" });

		later(11 * MINUTE);
		const code = world.mailedCode(ADA);

		expect((await browser.call("session.finish", { challengeId, code })).status).toBe(401);
	});

	it("stops mailing after five attempts in a quarter of an hour", async () => {
		const browser = new Browser(world);
		for (let i = 0; i < 7; i++)
			await browser.ok("session.start", { email: ADA, method: "email" });

		expect(world.mails).toHaveLength(5);
	});

	it("takes an app code once, and a recovery code once", async () => {
		const { secret, recoveryCodes } = await world.signInFully(ADA);
		const [recovery = ""] = recoveryCodes;
		const attempt = async (code: string) => {
			const browser = new Browser(world);
			const { challengeId } = await browser.ok("session.start", {
				email: ADA,
				method: "authenticator",
			});

			return (await browser.call("session.finish", { challengeId, code })).status;
		};

		expect(recoveryCodes).toHaveLength(10);
		// Setting the app up has already used the current code.
		expect(await attempt(appCode(secret))).toBe(401);
		later(MINUTE);
		expect(await attempt(appCode(secret))).toBe(200);
		expect(await attempt(recovery)).toBe(200);
		expect(await attempt(recovery)).toBe(401);
	});
});

describe("revoked access tokens", () => {
	it("refuses the token right after signing out, and keeps only a hash", async () => {
		const browser = await world.signIn(ADA);
		const stolen = browser.copy();
		const { payload } = unsafeDecode(accessToken(browser));

		expect(await meStatus(stolen)).toBe(200);
		await browser.ok("session.end");
		expect(await meStatus(stolen)).toBe(401);

		const rows = await world.db.select().from(revokedTokens);
		expect(rows).toEqual([
			{ idHash: sha256(`sid:${payload.sid}`), expiresAt: expect.any(Date) },
		]);
		expect(JSON.stringify(rows)).not.toContain(String(payload.sid));
	});

	it("is what refuses the token: lacewing says so, not only the ended session", async () => {
		const browser = await world.signIn(ADA);
		const token = accessToken(browser);
		await browser.ok("session.end");

		const { log, lines } = recordingLogger();
		expect(await verifyAccessToken(world.db, log, () => token)).toBeNull();
		expect(lines).toEqual([expect.objectContaining({ code: "JWT_REVOKED" })]);
	});

	it("leaves the person's other sessions alone", async () => {
		const [laptop, phone] = [await world.signIn(ADA), await world.signIn(ADA)];
		await laptop.ok("session.end");

		expect(await meStatus(phone)).toBe(200);
	});

	it("refuses the replaced token after a refresh, and accepts the new one", async () => {
		const browser = await world.signIn(ADA);
		const old = browser.copy();
		await browser.ok("session.refresh");

		expect(await meStatus(old)).toBe(401);
		expect(await meStatus(browser)).toBe(200);
	});

	it("deletes rows once the token has expired, not before", async () => {
		const browser = await world.signIn(ADA);
		await browser.ok("session.end");
		const now = Date.now();
		const count = async () => (await world.db.select().from(revokedTokens)).length;

		expect((await deleteExpired(world.db, new Date(now + 14 * MINUTE))).revokedTokens).toBe(0);
		expect(await count()).toBe(1);
		expect((await deleteExpired(world.db, new Date(now + 16 * MINUTE))).revokedTokens).toBe(1);
		expect(await count()).toBe(0);
	});

	it("deletes more rows than fit in one batch", async () => {
		await world.db.execute(sql`insert into revoked_tokens
			select md5(n::text), now() - interval '1 minute' from generate_series(1, 2500) n`);

		expect((await deleteExpired(world.db)).revokedTokens).toBe(2500);
	});

	it("answers 503, not signed out, when the list cannot be read", async () => {
		const token = accessToken(await world.signIn(ADA));
		const { log } = recordingLogger();
		const { db: missing } = createDatabase("postgres://x:x@127.0.0.1:1/x", log);

		await expect(verifyAccessToken(missing, log, () => token)).rejects.toMatchObject({
			code: "UNAVAILABLE",
		});
	});
});

describe("refresh tokens", () => {
	it("tells a second tab to try again, and keeps the session", async () => {
		const browser = await world.signIn(ADA);
		const tab = browser.copy();
		await browser.ok("session.refresh");

		expect((await tab.call("session.refresh")).status).toBe(409);
		expect(await meStatus(browser)).toBe(200);
	});

	it("ends the session when a used token comes back later", async () => {
		const browser = await world.signIn(ADA);
		const thief = browser.copy();
		await browser.ok("session.refresh");
		// Without the access cookie, as a copied refresh token would be used.
		thief.cookies.delete("access_token");

		later(11_000);
		expect((await thief.call("session.refresh")).status).toBe(401);
		expect(await meStatus(browser)).toBe(401);

		const events = await world.db
			.select()
			.from(auditEvents)
			.where(eq(auditEvents.action, "session.refresh_token_reused"));
		expect(events).toHaveLength(1);
	});

	it("does not outlive the session", async () => {
		const browser = await world.signIn(ADA);
		browser.cookies.delete("access_token");

		later(8 * 60 * MINUTE + 1000);
		expect((await browser.call("session.refresh")).status).toBe(401);

		await deleteExpired(world.db);
		expect(await world.db.select().from(sessions)).toEqual([]);
		expect(await world.db.select().from(refreshTokens)).toEqual([]);
	});
});

describe("changing how you sign in", () => {
	it("moves the address, ends the other sessions and renews this one", async () => {
		const [browser, phone] = [await world.signIn(ADA), await world.signIn(ADA)];
		const old = browser.copy();
		const { challengeId } = await browser.ok("account.startEmailChange", {
			email: "Ada@New.example",
		});
		await browser.ok("account.finishEmailChange", {
			challengeId,
			code: world.mailedCode("ada@new.example"),
		});

		expect(await meStatus(phone)).toBe(401);
		expect(await meStatus(old)).toBe(401);
		expect((await browser.get("account.me")).data.email).toBe("ada@new.example");
		expect(world.mails.at(-1)).toMatchObject({
			to: ADA,
			subject: "Your PaperWasp address was changed",
		});
	});

	it("needs a recent code", async () => {
		const browser = await world.signIn(ADA);
		later(6 * MINUTE);
		const reply = await browser.call("account.startEmailChange", { email: "x@example.com" });

		expect(reply.status).toBe(403);
		expect(reply.error?.data.confirmationRequired).toBe(true);
	});

	it("does not renew a session that has just been ended", async () => {
		const browser = await world.signIn(ADA);
		const { challengeId } = await browser.ok("account.startEmailChange", {
			email: "new@example.com",
		});
		await browser.copy().ok("session.end");
		const reply = await browser.call("account.finishEmailChange", {
			challengeId,
			code: world.mailedCode("new@example.com"),
		});

		expect(reply.status).toBe(401);
	});

	it("lists sessions and ends a chosen one", async () => {
		const [laptop, phone] = [await world.signIn(ADA), await world.signIn(ADA)];
		const { data } = await laptop.get("account.sessions");
		const other = data.find((session: { current: boolean }) => !session.current);

		expect(data).toHaveLength(2);
		await laptop.ok("account.endSession", { sessionId: other.id });
		expect(await meStatus(phone)).toBe(401);
		expect(await meStatus(laptop)).toBe(200);
	});

	it("cannot end somebody else's session", async () => {
		await world.person("bob@example.com");
		const [ada, bob] = [await world.signIn(ADA), await world.signIn("bob@example.com")];
		const { data } = await bob.get("account.sessions");

		const reply = await ada.call("account.endSession", { sessionId: data[0].id });
		expect(reply.status).toBe(404);
		expect(await meStatus(bob)).toBe(200);
	});
});
