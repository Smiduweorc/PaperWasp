import { AxeBuilder } from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { ADMIN_PANEL, stateOf, USER_APP } from "./helpers.ts";
import { ADMIN_ROUTES, type Route, USER_ROUTES } from "./routes.ts";

const RULES = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];
/** 320 px is also what a 1280 px window shows at 400% zoom. */
const WIDTHS = [320, 768, 1440];

async function settled(page: Page) {
	await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
	await expect(page.getByText(/^Loading /)).toHaveCount(0);
}

async function check(page: Page, base: string, [path]: Route) {
	const errors: string[] = [];
	// A 403 is how the server asks for codes; what the page makes of it is checked elsewhere.
	page.on("console", (message) => {
		if (message.type() === "error" && !message.text().includes("status of 403"))
			errors.push(message.text());
	});
	page.on("pageerror", ({ message }) => errors.push(message));
	await page.goto(base + path);
	for (const colorScheme of ["light", "dark"] as const) {
		await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
		for (const width of WIDTHS) {
			await page.setViewportSize({ width, height: 900 });
			await settled(page);
			const wider = await page.evaluate(
				() => document.documentElement.scrollWidth - innerWidth,
			);
			expect
				.soft(wider, `${width} px ${colorScheme}: scrolls sideways`)
				.toBeLessThanOrEqual(0);
			if (width === 768) continue;
			const { violations } = await new AxeBuilder({ page }).withTags(RULES).analyze();
			expect
				.soft(
					violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`),
					`${width} px ${colorScheme}`,
				)
				.toEqual([]);
		}
	}
	expect(errors).toEqual([]);
}

test.describe("user app", () => {
	test.use({ storageState: stateOf("lin") });
	for (const route of USER_ROUTES) test(route[0], ({ page }) => check(page, USER_APP, route));
});

test.describe("admin panel", () => {
	test.use({ storageState: stateOf("ada") });
	for (const route of ADMIN_ROUTES) test(route[0], ({ page }) => check(page, ADMIN_PANEL, route));
});

for (const base of [USER_APP, ADMIN_PANEL]) {
	test(`${base}/sign-in`, ({ page }) => check(page, base, ["/sign-in", ""]));
}
