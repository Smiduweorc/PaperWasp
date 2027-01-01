import { beforeEach, describe, expect, it } from "vitest";
import { type Browser, World } from "../test/world";

/** The doors themselves: cookies, CSRF, bearer tokens and what an error gives away. */
describe("over HTTP", () => {
	let world: World;
	let ada: Browser;

	beforeEach(async () => {
		world = await World.create();
		await world.person("ada@example.com");
		ada = await world.signIn("ada@example.com");
	});

	it("takes the access token as a bearer header on REST", async () => {
		const authorization = `Bearer ${ada.cookies.get("access_token")}`;
		const response = await world.rest("/api/v1/account", { authorization });

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ email: "ada@example.com" });
		expect((await world.rest("/api/v1/account")).status).toBe(401);
	});

	it("refuses a change without the CSRF header", async () => {
		ada.cookies.delete("csrf_token");

		expect((await ada.call("account.changeName", { name: "Eve" })).status).toBe(403);
	});

	it("refuses a tampered token", async () => {
		const token = ada.cookies.get("access_token") ?? "";
		ada.cookies.set("access_token", `${token.slice(0, -6)}AAAAAA`);

		expect((await ada.get("account.me")).status).toBe(401);
	});

	it("tells the client nothing about a failed query", async () => {
		await world.db.execute("drop table code_challenges");
		const reply = await ada.call("session.start", { email: "a@example.com", method: "email" });

		expect(reply.status).toBe(500);
		expect(reply.error?.message).toBe("Internal server error");
		expect(JSON.stringify(reply)).not.toMatch(/select|insert|code_challenges|\.ts:/i);
	});
});
