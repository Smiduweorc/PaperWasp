import { defineConfig } from "@playwright/test";

/**
 * Runs against servers that are already up, see e2e/README in the comment of setup.ts.
 * One worker: the tests share one database, and one browser is enough for one machine.
 */
export default defineConfig({
	testDir: "e2e",
	outputDir: "node_modules/.playwright",
	workers: 1,
	timeout: 30_000,
	expect: { timeout: 7_000 },
	forbidOnly: Boolean(process.env.CI),
	reporter: "line",
	use: {
		trace: "retain-on-failure",
		launchOptions: process.env.CHROMIUM_PATH
			? { executablePath: process.env.CHROMIUM_PATH }
			: {},
	},
	projects: [
		{ name: "setup", testMatch: "setup.ts" },
		{ name: "tests", dependencies: ["setup"] },
	],
});
