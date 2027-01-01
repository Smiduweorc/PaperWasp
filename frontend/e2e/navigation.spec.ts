import { expect, type Page, test } from "@playwright/test";
import { ADMIN_PANEL, stateOf, USER_APP } from "./helpers.ts";
import { JOBS, NOBODY, PEOPLE } from "./people.ts";
import { ADMIN_ROUTES, type Route, USER_ROUTES } from "./routes.ts";

/** A link from outside and a reload both have to show the same place. */
async function opens(page: Page, base: string, [path, heading, record]: Route) {
	await page.goto(base + path);
	for (const again of [false, true]) {
		if (again) await page.reload();
		await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading);
		if (record)
			await expect(
				page.getByRole("heading", { level: 2 }).filter({ hasText: record }).first(),
			).toBeVisible();
		await expect(page).toHaveTitle(record ? /./ : new RegExp(`${heading}|- PaperWasp$`));
	}
}

test.describe("the user app", () => {
	test.use({ storageState: stateOf("lin") });

	for (const route of USER_ROUTES) {
		test(`opens ${route[0]}`, ({ page }) => opens(page, USER_APP, route));
	}

	test("marks the place, also inside it", async ({ page }) => {
		await page.goto(`${USER_APP}/history/${JOBS.mixed}`);
		await expect(page.locator("nav a[aria-current=page]").first()).toHaveText("History");
	});
});

test.describe("lists in the user app", () => {
	test.use({ storageState: stateOf("tom") });

	test("keep filter, page and record through Back, Forward and reload", async ({ page }) => {
		await page.goto(USER_APP);
		await page.getByRole("link", { name: "History" }).click();
		await page.getByLabel("Show").selectOption("completed");
		await page.getByRole("button", { name: "Next" }).click();
		await expect(page).toHaveURL(/show=completed.*after=|after=.*show=completed/);
		const list = page.url();
		const first = page
			.getByRole("list", { name: /Conversions/ })
			.getByRole("link")
			.first();
		await expect(first).toContainText("Scan");
		const name = await first.innerText();
		await first.click();
		await expect(page).toHaveURL(/history\/.*show=completed/);
		const record = page.url();
		await page.goBack();
		await expect(page).toHaveURL(list);
		await expect(first).toHaveText(name);
		await page.goForward();
		await expect(page).toHaveURL(record);
		await page.reload();
		await page.getByRole("link", { name: "All conversions" }).click();
		await expect(page).toHaveURL(list);
		await page.getByRole("button", { name: "Previous" }).click();
		await expect(page).not.toHaveURL(/after=/);
	});
});

test.describe("the admin panel", () => {
	test.use({ storageState: stateOf("ada") });

	for (const route of ADMIN_ROUTES) {
		test(`opens ${route[0]}`, ({ page }) => opens(page, ADMIN_PANEL, route));
	}

	test("keeps the search when a person is closed again", async ({ page }) => {
		await page.goto(`${ADMIN_PANEL}/people`);
		await page.getByLabel("Find by name or email").fill("chen");
		await expect(page).toHaveURL(/search=chen/);
		await page.getByRole("link", { name: "Lin Chen" }).click();
		await page
			.getByRole("navigation", { name: "Lin Chen" })
			.getByRole("link", { name: "Usage" })
			.click();
		await expect(page).toHaveURL(/search=chen.*tab=usage|tab=usage.*search=chen/);
		await page.goBack();
		await page.goBack();
		await expect(page).toHaveURL(`${ADMIN_PANEL}/people?search=chen`);
		await expect(page.getByLabel("Find by name or email")).toHaveValue("chen");
	});

	test("finds a person, a page and a conversion from anywhere", async ({ page }) => {
		await page.goto(`${ADMIN_PANEL}/queues`);
		await expect(page.getByRole("heading", { name: "Queues" })).toBeVisible();
		await page.keyboard.press("Control+k");
		await page.keyboard.type("grace");
		await expect(
			page.getByRole("dialog").getByRole("link", { name: /Grace Hopper/ }),
		).toBeVisible();
		await page.keyboard.press("Enter");
		await expect(page).toHaveURL(`${ADMIN_PANEL}/people/${PEOPLE.grace.id}`);
		await page.getByRole("button", { name: /^Find/ }).click();
		await page.keyboard.type(JOBS.failed);
		await page.keyboard.press("Enter");
		await expect(page).toHaveURL(new RegExp(`conversions\\?about=${JOBS.failed}`));
	});

	test("a record that is gone says so and leads back", async ({ page }) => {
		await page.goto(`${ADMIN_PANEL}/conversions/${NOBODY}`);
		await expect(page.getByText("This conversion does not exist")).toBeVisible();
		await page.getByRole("link", { name: "All conversions" }).click();
		await expect(page).toHaveURL(`${ADMIN_PANEL}/conversions`);
	});
});

test.describe("the panel for an operator", () => {
	test.use({ storageState: stateOf("omar") });

	test("shows only what they may open", async ({ page }) => {
		await page.goto(ADMIN_PANEL);
		await expect(page.locator("nav a:visible")).toHaveText([
			/^Overview\d+ for your attention$/,
			"Usage",
			"Queues",
			"Conversions",
			"Approvals",
			"Account",
		]);
		for (const path of ["/people", "/roles", "/audit", "/settings"]) {
			await page.goto(ADMIN_PANEL + path);
			await expect(page.getByRole("heading", { name: "No access" })).toBeVisible();
		}
		await page.getByRole("link", { name: "Go to the overview" }).click();
		await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
	});
});
