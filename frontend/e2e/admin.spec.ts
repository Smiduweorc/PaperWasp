import { type Browser, expect, type Page, test } from "@playwright/test";
import { ADMIN_PANEL, enterCodes, stateOf } from "./helpers.ts";
import {
	APPROVALS,
	DEPARTMENTS,
	FAILED_TASK,
	PEOPLE,
	type PersonKey,
	RESULT_FILE,
	ROLES,
} from "./people.ts";

const dialogOf = (page: Page) => page.locator("dialog[open]:not([data-codes])");

/** Presses the button of the open dialog, with a reason, and gives codes if asked for them. */
async function finish(
	page: Page,
	person: PersonKey,
	action: string | RegExp,
	reason = "Agreed by phone",
) {
	const dialog = dialogOf(page);
	const since = Date.now();
	const field = dialog.getByLabel("Reason");
	if (await field.isVisible()) await field.fill(reason);
	await dialog.getByRole("button", { name: action, exact: true }).click();
	const codes = page.locator("dialog[data-codes]");
	await expect(codes.or(page.getByRole("main")).first()).toBeAttached();
	const isAsked = await codes.waitFor({ timeout: 2_000 }).then(
		() => true,
		() => false,
	);
	if (isAsked) await enterCodes(page, person, since);
	await expect(page.locator("dialog[open]")).toHaveCount(0);
}

async function pageOf(browser: Browser, person: PersonKey) {
	const context = await browser.newContext({ storageState: stateOf(person) });

	return context.newPage();
}

test.describe.configure({ mode: "serial" });
test.setTimeout(90_000);

let page: Page;
test.beforeAll(async ({ browser }) => {
	page = await pageOf(browser, "ada");
});
test.beforeEach(() => page.goto(ADMIN_PANEL));
test.afterAll(() => page.context().close());

const place = (name: string) =>
	page.getByRole("navigation", { name: "Main" }).getByRole("link", { name });

test("finds out why a conversion failed, and retries it", async () => {
	await place("Conversions").click();
	await page.getByLabel("State").selectOption("failed");
	await page.getByRole("link", { name: "PowerPoint (PPTX) to PDF" }).click();
	await expect(page.getByText("source file could not be loaded").first()).toBeVisible();
	await page.getByRole("button", { name: "Retry" }).click();
	await finish(page, "ada", "Retry");
	await expect(page.getByRole("article").getByText("Waiting", { exact: true })).toBeVisible();
	await expect(page).toHaveURL(new RegExp(FAILED_TASK));
});

test("adds a colleague to a department", async () => {
	await place("Departments").click();
	await page.getByRole("link", { name: "Design" }).click();
	await page.getByRole("button", { name: "Add people" }).click();
	await page.getByLabel("Name or email").fill("person 09");
	await page.getByRole("button", { name: "Add Person 09" }).click();
	await expect(page.getByText("Person 09 was added.")).toBeVisible();
	await page.getByRole("button", { name: "Done" }).click();
	await expect(page.getByRole("link", { name: "Person 09" })).toBeVisible();
});

test("gives a role on the page of a person", async () => {
	await page.goto(`${ADMIN_PANEL}/people/${PEOPLE.mei.id}`);
	await expect(page.getByRole("checkbox", { name: "Owner" })).toBeDisabled();
	await page.getByRole("checkbox", { name: "API user" }).check();
	await expect(page.getByText("Gets API user.")).toBeVisible();
	await page.getByRole("button", { name: "Undo" }).click();
	await expect(page.getByRole("checkbox", { name: "API user" })).not.toBeChecked();
	await page.getByRole("checkbox", { name: "API user" }).check();
	await page.getByRole("button", { name: "Save changes" }).click();
	await expect(dialogOf(page).getByText(/signs them out/)).toBeVisible();
	await finish(page, "ada", "Save changes");
	await expect(page.getByRole("checkbox", { name: "API user" })).toBeChecked();
	await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
});

test("gives a role to several people at once, and takes it again", async () => {
	await page.goto(`${ADMIN_PANEL}/roles/${ROLES.keyMaker}?tab=members`);
	await expect(page.getByRole("link", { name: "Mei Tanaka" })).toBeVisible();
	await page.getByRole("button", { name: "Add people" }).click();
	const dialog = dialogOf(page);
	await dialog.getByRole("searchbox").fill("person 1");
	await dialog.getByRole("checkbox", { name: "Person 11" }).check();
	await dialog.getByRole("checkbox", { name: "Person 12" }).check();
	await finish(page, "ada", "Add 2 people");
	await expect(page.getByRole("link", { name: "Members (3)" })).toBeVisible();
	await page.getByRole("checkbox", { name: "Choose Person 11" }).check();
	await page.getByRole("checkbox", { name: "Choose Person 12" }).check();
	await page.getByRole("button", { name: "Remove the role from 2 people" }).click();
	await finish(page, "ada", "Remove role");
	await expect(page.getByRole("link", { name: "Members (1)" })).toBeVisible();
});

test("moves a role without a mouse", async () => {
	await place("Roles").click();
	const names = page.getByRole("list", { name: /Roles/ }).getByRole("link");
	await expect(names.nth(4)).toHaveText("Auditor");
	const menu = page.getByRole("button", { name: "Move Auditor" });
	await menu.focus();
	await page.keyboard.press("Enter");
	const since = Date.now();
	await page.getByRole("button", { name: "Move up" }).press("Enter");
	if (
		await page
			.locator("dialog[data-codes]")
			.waitFor({ timeout: 2_000 })
			.then(
				() => true,
				() => false,
			)
	)
		await enterCodes(page, "ada", since);
	await expect(names.nth(3)).toHaveText("Auditor");
	await page.reload();
	await expect(names.nth(3)).toHaveText("Auditor");
});

test("moves a role by dragging it", async () => {
	await place("Roles").click();
	const names = page.getByRole("list", { name: /Roles/ }).getByRole("link");
	await expect(names.nth(3)).toHaveText("Auditor");
	const rows = page.getByRole("list", { name: /Roles/ }).getByRole("listitem");
	await rows.nth(4).dragTo(rows.nth(3));
	await expect(names.nth(4)).toHaveText("Auditor");
	await expect(page.getByText("Order saved.")).toBeVisible();
});

test("stops a person from making API keys, and says why they cannot", async () => {
	await page.goto(`${ADMIN_PANEL}/people/${PEOPLE.lin.id}?tab=keys`);
	await expect(page.getByText(/Can create and replace API keys/)).toBeVisible();
	await page.getByRole("button", { name: "Block API keys" }).click();
	await dialogOf(page).getByLabel("Also revoke the keys they have now").check();
	await finish(page, "ada", "Block API keys");
	await expect(page.getByText(/API keys are blocked/)).toBeVisible();
	await page.getByRole("button", { name: "Allow API keys" }).click();
	await finish(page, "ada", "Allow API keys");
	await expect(page.getByText(/Can create and replace API keys/)).toBeVisible();
});

test("pauses and resumes a kind of conversion", async () => {
	await place("Queues").click();
	await page.getByRole("button", { name: "Pause E-books" }).click();
	await finish(page, "ada", "Pause", "Update of the converter");
	await expect(page.getByText(/Update of the converter/)).toBeVisible();
	await page.getByRole("button", { name: "Resume E-books" }).click();
	await finish(page, "ada", "Resume");
	await expect(page.getByRole("button", { name: "Pause E-books" })).toBeVisible();
});

test("says when a retry will not help", async () => {
	await page.goto(`${ADMIN_PANEL}/conversions?status=failed`);
	await page.getByRole("list").getByRole("link").first().click();
	await expect(
		page.getByText(/will probably fail again|will probably block it again/),
	).toBeVisible();
	await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
});

test("sees who opened a file", async () => {
	await place("Conversions").click();
	await page.goto(`${ADMIN_PANEL}/conversions?about=${RESULT_FILE}`);
	await page.getByRole("link", { name: "HEIC to JPEG" }).click();
	await page.getByRole("link", { name: "Who opened the result" }).click();
	await expect(page).toHaveURL(new RegExp(`target=${RESULT_FILE}`));
	await expect(page.getByRole("link", { name: "Downloaded a file" }).first()).toBeVisible();
	await expect(page.getByText("Tom Becker").first()).toBeVisible();
	await page.getByRole("link", { name: "Downloaded a file" }).first().click();
	await expect(page.getByText("10.1.4.20")).toBeVisible();
});

test("exports the audit trail", async () => {
	await place("Audit trail").click();
	await page.getByRole("button", { name: "Export" }).click();
	const today = new Date().toLocaleDateString("sv");
	await dialogOf(page).getByLabel("First day").fill(today);
	await dialogOf(page).getByLabel("Last day").fill(today);
	const download = page.waitForEvent("download");
	await finish(page, "ada", "Export");
	expect((await download).suggestedFilename()).toBe(`paperwasp-audit-${today}-${today}.jsonl`);
});

test("decides about what somebody else asked for, but not about their own", async ({ browser }) => {
	await place("Approvals").click();
	await page.getByRole("link", { name: "Open another person's file in Design" }).click();
	await expect(page.getByText("Data protection request 2026-118").last()).toBeVisible();
	await page.getByRole("button", { name: "Refuse" }).click();
	await finish(page, "ada", "Refuse", "Ask the owner first");
	await expect(page.getByText("Ask the owner first")).toBeVisible();

	const grace = await pageOf(browser, "grace");
	await grace.goto(`${ADMIN_PANEL}/approvals/${APPROVALS.role}`);
	await expect(
		grace.getByText("Someone else has to approve or refuse your request."),
	).toBeVisible();
	await expect(grace.getByRole("button", { name: "Approve" })).toHaveCount(0);
	await grace.context().close();
});

test("changes a setting and finds the earlier ones", async () => {
	await place("Settings").click();
	await page.getByRole("link", { name: "Earlier settings" }).click();
	await expect(page.getByText("Current", { exact: true })).toBeVisible();
	await page
		.getByRole("button", { name: /^Use again/ })
		.first()
		.click();
	await finish(page, "ada", "Use these settings", "Back to two weeks");
	// The other owner has an authenticator as well, so the change waits for her.
	await expect(page.getByText(/Sent for approval/)).toBeVisible();
	await place("Approvals").click();
	await expect(page.getByText("Back to two weeks")).toBeVisible();
});

/** Through the form itself: "Use again" above has a dialog of its own. */
test("saves a setting typed into the form", async () => {
	await place("Settings").click();
	await page.getByLabel("Files converted at the same time").fill("7");
	await page.getByRole("button", { name: "Save changes" }).click();
	await finish(page, "ada", "Save changes", "Fewer at once");
	await expect(page).toHaveURL(`${ADMIN_PANEL}/settings`);
	await page.reload();
	await expect(page.getByLabel("Files converted at the same time")).toHaveValue("7");
});

test("a change that a second person has to approve is not asked for twice", async ({ browser }) => {
	const main = page.getByRole("main");
	await place("Settings").click();
	await page.getByLabel("Keep originals for").fill("2");
	await page.getByRole("button", { name: "Save changes" }).click();
	// It names how many stored files are lost.
	await finish(page, "ada", /^Save and delete \d+ files?$/, "Delete originals sooner");
	await expect(main.getByText("Waiting for approval").first()).toBeVisible();
	await expect(page.getByLabel("Keep originals for")).toBeDisabled();
	await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
	await page.reload();
	await expect(page.getByLabel("Keep originals for")).toBeDisabled();
	// The newest request comes first.
	await main.getByRole("link", { name: "Open the request" }).first().click();
	await expect(main.getByText("Delete originals sooner").last()).toBeVisible();

	const grace = await pageOf(browser, "grace");
	await grace.goto(page.url());
	await grace.getByRole("button", { name: "Approve" }).click();
	await finish(grace, "grace", "Approve");
	await expect(grace.getByRole("article").getByText("Approved", { exact: true })).toBeVisible();
	await grace.context().close();
	await place("Settings").click();
	await page.reload();
	await expect(page.getByLabel("Keep originals for")).toHaveValue("2");
	await expect(page.getByLabel("Keep originals for")).toBeEnabled();
});

test("asks before unsaved changes are lost", async () => {
	await page.goto(`${ADMIN_PANEL}/roles/${ROLES.keyMaker}`);
	const box = page.getByRole("checkbox", { name: "See usage" });
	await box.check();
	await page.getByRole("link", { name: /^Members/ }).click();
	await dialogOf(page).getByRole("button", { name: "Stay on this page" }).click();
	await expect(box).toBeChecked();
	await place("People").click();
	await dialogOf(page).getByRole("button", { name: "Leave without saving" }).click();
	await expect(page).toHaveURL(/people/);
});

test("finds a setting by an everyday word", async () => {
	await expect(place("Settings")).toBeVisible();
	await page.keyboard.press("Control+k");
	await dialogOf(page).getByRole("searchbox").fill("virus");
	await dialogOf(page)
		.getByRole("link", { name: /Scan every file for viruses/ })
		.click();
	await expect(page).toHaveURL(/settings#setting-virusScan/);
	await expect(page.getByLabel("Scan every file for viruses")).toBeInViewport();
});

test("invites somebody who was not found, into the department", async () => {
	await page.goto(`${ADMIN_PANEL}/departments/${DEPARTMENTS.legal}`);
	await page.getByRole("button", { name: "Add people" }).click();
	await page.getByLabel("Name or email").fill("new.person@example.com");
	await page.getByRole("link", { name: "Invite new.person@example.com" }).click();
	const dialog = dialogOf(page);
	await expect(dialog.getByLabel("Work email")).toHaveValue("new.person@example.com");
	await expect(dialog.getByLabel("Department (optional)")).toHaveValue(DEPARTMENTS.legal);
	await dialog.getByLabel("Name").fill("New Person");
	await dialog.getByRole("checkbox", { name: "API user" }).check();
	await finish(page, "ada", "Invite");
	await expect(page.getByRole("heading", { name: "New Person" })).toBeVisible();
	await expect(page.getByRole("checkbox", { name: "API user" })).toBeChecked();
	await page.getByRole("link", { name: "Departments" }).last().click();
	await page.getByRole("button", { name: "Remove from Legal" }).click();
	await finish(page, "ada", "Remove");
	await expect(page.getByText(/Not in a department yet/)).toBeVisible();
	await page.getByRole("button", { name: "Add to a department" }).click();
	await finish(page, "ada", "Add");
	await expect(page.getByRole("button", { name: /^Remove from/ })).toBeVisible();
});

test("the audit trail says who did what to whom", async () => {
	await page.goto(`${ADMIN_PANEL}/audit?action=person.roles_changed&target=${PEOPLE.lin.id}`);
	await page
		.getByRole("link", { name: "Gave Lin Chen the role Department lead" })
		.first()
		.click();
	const facts = page.getByRole("article");
	await expect(facts.getByRole("link", { name: "Lin Chen" })).toBeVisible();
	await expect(facts.getByText("Leads Design")).toBeVisible();
	await expect(facts.getByText(/[{}]|0000-4000/)).toHaveCount(0);
	await place("Audit trail").click();
	await expect(page.getByRole("link", { name: "Changed", exact: false }).first()).toBeVisible();
	await expect(page.getByRole("link", { name: "Opened the audit trail" })).toHaveCount(0);
	await page.getByLabel(/Also show when the audit trail/).check();
	await expect(page.getByRole("link", { name: "Opened the audit trail" }).first()).toBeVisible();
	await page.getByLabel(/Also show when the audit trail/).uncheck();
	await page.getByRole("button", { name: "Anyone" }).click();
	await dialogOf(page).getByRole("searchbox").fill("tom");
	await dialogOf(page).getByRole("button", { name: "Choose Tom Becker" }).click();
	await expect(page).toHaveURL(new RegExp(`actor=${PEOPLE.tom.id}`));
	await expect(page.getByRole("link", { name: /Gave/ })).toHaveCount(0);
});

test("saves a limit of a department, and stays on its tab", async () => {
	await page.goto(`${ADMIN_PANEL}/departments/${DEPARTMENTS.design}`);
	await page.getByRole("link", { name: "Limits" }).click();
	await page.getByLabel("Largest file").fill("500");
	await page.getByRole("button", { name: "Save changes" }).click();
	await finish(page, "ada", "Save changes", "Small files only");
	await expect(page).toHaveURL(/tab=limits/);
	await page.reload();
	await expect(page.getByLabel("Largest file")).toHaveValue("500");
});

test("saves the tables of the usage page", async () => {
	await place("Usage").click();
	const download = page.waitForEvent("download");
	await page.getByRole("button", { name: "Download CSV" }).first().click();
	expect((await download).suggestedFilename()).toBe("paperwasp-departments.csv");
	await page.getByRole("main").getByRole("link", { name: "Design" }).click();
	await expect(page).toHaveURL(new RegExp(`${DEPARTMENTS.design}.*tab=usage`));
});

test("the menu counts what the Overview lists", async ({ browser }) => {
	const page = await pageOf(browser, "ada");
	await page.goto(ADMIN_PANEL);
	const list = page.getByRole("list", { name: "Needs attention" });
	await expect(list).toBeVisible();
	const rows = await list.getByRole("listitem").count();

	expect(rows).toBeGreaterThan(0);
	await expect(
		page.getByRole("link", { name: `Overview ${rows} for your attention` }),
	).toBeVisible();
});
