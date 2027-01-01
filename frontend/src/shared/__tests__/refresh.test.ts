import { describe, expect, it, vi } from "vitest";
import { createRefresher } from "../api/refresh";

/** One browser: tabs share the cookie and the lock. */
function browser(answer: (sent: number) => number = () => 200) {
	let token: string | undefined = "t0";
	let queue: Promise<unknown> = Promise.resolve();
	const send = vi.fn(async () => {
		const status = answer(send.mock.calls.length);
		if (status === 200) token = `t${send.mock.calls.length}`;

		return status;
	});
	const newTab = () =>
		createRefresher({
			lock: (run) => {
				const result = queue.then(run);
				queue = result.catch(() => {});

				return result;
			},
			currentToken: () => token,
			send,
			wait: async () => undefined,
		});

	return { newTab, send, signOut: () => (token = undefined) };
}

describe("session refresh", () => {
	it("happens once for many refused calls in several tabs", async () => {
		const { newTab, send } = browser();
		const [one, two] = [newTab(), newTab()];

		expect(await Promise.all([one("t0"), one("t0"), two("t0")])).toEqual([
			"refreshed",
			"refreshed",
			"refreshed",
		]);
		expect(send).toHaveBeenCalledTimes(1);
	});

	it("happens again when the new session is refused later", async () => {
		const { newTab, send } = browser();
		const refresh = newTab();
		await refresh("t0");
		await refresh("t1");

		expect(send).toHaveBeenCalledTimes(2);
	});

	it("takes 409 as done, because another tab was first", async () => {
		expect(await browser(() => 409).newTab()("t0")).toBe("refreshed");
	});

	it("ends on 401, and without a cookie does not even ask", async () => {
		expect(await browser(() => 401).newTab()("t0")).toBe("ended");

		const { newTab, send, signOut } = browser();
		signOut();
		expect(await newTab()("t0")).toBe("ended");
		expect(send).not.toHaveBeenCalled();
	});

	it("does not sign anybody out because the server is down", async () => {
		await expect(browser(() => 503).newTab()("t0")).rejects.toThrow("503");
	});
});
