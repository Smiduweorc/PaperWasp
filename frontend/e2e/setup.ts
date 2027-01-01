import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test as setup } from "@playwright/test";
import { ADMIN_PANEL, enterCodes, signIn, stateOf, USER_APP } from "./helpers.ts";

/**
 * Needs two servers on one database that ends in _web or _e2e: SURFACE=user with
 * WEB_ROOT=dist/user on USER_URL, SURFACE=admin with WEB_ROOT=dist/admin on ADMIN_URL,
 * and Mailpit on MAIL_URL.
 */
setup.setTimeout(120_000);

setup("a fresh organisation", () => {
	mkdirSync(`${import.meta.dirname}/.auth`, { recursive: true });
	execFileSync("bun", [`${import.meta.dirname}/seed.ts`]);
});

for (const person of ["tom", "lin", "nora"] as const) {
	setup(`${person} signs in`, async ({ page }) => {
		await page.goto(USER_APP);
		await signIn(page, person);
		await expect(page.getByRole("heading", { name: "Convert", level: 1 })).toBeVisible();
		await page.context().storageState({ path: stateOf(person) });
	});
}

setup("omar signs in to the admin panel", async ({ page }) => {
	await page.goto(ADMIN_PANEL);
	await signIn(page, "omar");
	await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
	await page.context().storageState({ path: stateOf("omar") });
});

for (const person of ["ada", "grace"] as const) {
	setup(`${person} adds an authenticator app`, async ({ page }) => {
		await page.goto(ADMIN_PANEL);
		await signIn(page, person);
		await page.getByRole("link", { name: "Add an authenticator app" }).click();
		const since = Date.now();
		await page.getByRole("button", { name: "Add authenticator" }).click();
		const isAsked = await Promise.race([
			page
				.getByRole("dialog")
				.waitFor()
				.then(() => true),
			page
				.getByText("Can't scan it?")
				.waitFor()
				.then(() => false),
		]);
		if (isAsked) await enterCodes(page, person, since);
		await page.getByText("Can't scan it?").click();
		const secret = await page.locator("details p").innerText();
		writeFileSync(stateOf(`${person}-secret`), secret.replaceAll(/\s/g, ""));
		await enterCodes(page, person, since);
		await expect(page.getByText("Each code works once")).toBeVisible();
		await page.getByRole("button", { name: "I saved my codes" }).click();
		await page.context().storageState({ path: stateOf(person) });
	});
}
