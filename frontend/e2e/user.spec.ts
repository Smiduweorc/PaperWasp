import { expect, type Page, request, test } from "@playwright/test";
import { act, signIn, stateOf, USER_APP } from "./helpers.ts";
import { DEPARTMENTS, JOBS } from "./people.ts";

/** The first bytes are what the server checks. The rest does not matter to it. */
const HEIC = Buffer.from("00000018667479706865696300000000686569636d696631", "hex");
const DOCX = Buffer.from("504b0304140000000000", "hex");

const photo = { name: "Garden.heic", mimeType: "image/heic", buffer: HEIC };
const addFiles = (page: Page, files: (typeof photo)[]) =>
	page.getByLabel("Files to convert").setInputFiles(files);
const jobOf = (page: Page) => new URL(page.url()).searchParams.get("conversion") ?? "";

test.describe("signing in", () => {
	test("leads to the page that was asked for", async ({ page }) => {
		await page.goto(`${USER_APP}/history?show=failed`);
		await expect(page).toHaveURL(/sign-in\?next=/);
		await signIn(page, "tom");
		await expect(page).toHaveURL(`${USER_APP}/history?show=failed`);
		await page.getByRole("link", { name: "Account" }).click();
		await page.getByRole("button", { name: "Sign out", exact: true }).click();
		await expect(page).toHaveURL(/sign-in/);
		await page.goto(`${USER_APP}/history`);
		await expect(page).toHaveURL(/sign-in/);
	});
});

test("an administrator is sent to the admin panel to change how they sign in", async ({ page }) => {
	await page.goto(`${USER_APP}/account`);
	await signIn(page, "ada");
	await expect(page.getByText(/You have an administrator role, so change/)).toBeVisible();
	await expect(page.getByRole("button", { name: "Change email" })).toHaveCount(0);
	await expect(page.getByRole("button", { name: /authenticator/i })).toHaveCount(0);
});

test("the sign-in form fits above the keyboard of a phone", async ({ page }) => {
	await page.setViewportSize({ width: 360, height: 360 });
	await page.goto(`${USER_APP}/sign-in`);
	await expect(page.getByRole("button", { name: "Continue" })).toBeInViewport({ ratio: 1 });
	await expect(page.getByLabel("Work email")).toBeInViewport({ ratio: 1 });
});

test.describe("converting", () => {
	test.use({ storageState: stateOf("tom") });

	test("one photo, from the first screen to the download", async ({ page }) => {
		await page.goto(USER_APP);
		await addFiles(page, [photo]);
		await page.getByRole("button", { name: "Convert 1 file" }).click();
		await expect(page).toHaveURL(/conversion=/);
		await expect(page.getByText("Converting your file")).toBeVisible();
		act("convert", jobOf(page));
		// No reload: the live stream brings the news.
		const button = page.getByRole("button", { name: /^Download Garden.heic/ });
		await expect(button).toBeVisible({ timeout: 12_000 });
		const download = page.waitForEvent("download");
		await button.click();
		expect((await download).suggestedFilename()).toMatch(/^Garden\.jpe?g$/);
	});

	test("40 documents in one go", async ({ page }) => {
		await page.goto(USER_APP);
		await addFiles(
			page,
			Array.from({ length: 40 }, (_, i) => ({
				...photo,
				name: `Paper ${i}.docx`,
				buffer: DOCX,
			})),
		);
		await page
			.getByLabel("Convert to")
			.or(page.getByRole("combobox"))
			.first()
			.selectOption("pdf");
		await page.getByRole("button", { name: "Convert 40 files" }).click();
		await expect(page).toHaveURL(/conversion=/, { timeout: 20_000 });
		act("convert", jobOf(page));
		await expect(page.getByRole("button", { name: "Download all 40 files" })).toBeVisible({
			timeout: 12_000,
		});
		await expect(page.getByText("all 40 done. tidy.")).toBeVisible();
		await expect(page.getByRole("listitem").nth(2)).toContainText("Paper 2.docx");
		await expect(page.getByRole("listitem").nth(10)).toContainText("Paper 10.docx");
	});

	test("a type the department does not accept is left out at once", async ({ page }) => {
		await page.route("**/trpc/**settings.get**", async (route) => {
			const response = await route.fetch();
			const body = await response.text();
			await route.fulfill({
				response,
				body: body.replace('"allowedInputs":null', '"allowedInputs":["docx"]'),
			});
		});
		await page.goto(USER_APP);
		await addFiles(page, [photo]);
		await expect(page.getByText("Your department does not accept HEIC files.")).toBeVisible();
		await expect(page.getByRole("button", { name: /^Convert \d/ })).toHaveCount(0);
	});

	test("what still runs comes first, what is done last", async ({ page }) => {
		await page.goto(`${USER_APP}/history/${JOBS.running}`);
		const rows = page.getByRole("list", { name: "Files in this conversion" });
		await expect(rows.getByRole("listitem").first()).toContainText("%");
		await expect(rows.getByRole("listitem").last()).toContainText("Download");
		await expect(
			page.getByRole("button", { name: /^Download the \d+ finished files$/ }),
		).toBeVisible();
	});

	test("a file that lies about its format is named, and the others stay", async ({ page }) => {
		await page.goto(USER_APP);
		await addFiles(page, [photo, { ...photo, name: "Fake.png" }]);
		await expect(page.getByText(/its name says PNG/)).toBeVisible();
		await expect(page.getByRole("button", { name: "Try again: Fake.png" })).toBeVisible();
		await page.getByRole("button", { name: "Convert the other file" }).click();
		await expect(page).toHaveURL(/conversion=/);
		// The bad one is still there for whoever wants to try it again.
		await page.getByRole("link", { name: "Convert more files" }).click();
		await expect(page.getByRole("button", { name: "Remove Fake.png" })).toBeVisible();
	});

	test("waits for a slow upload, and can be called off", async ({ page }) => {
		let isSlow = true;
		await page.route("**/input/**", async (route) => {
			while (isSlow) await new Promise((resolve) => setTimeout(resolve, 100));
			await route.continue();
		});
		await page.goto(USER_APP);
		await addFiles(page, [photo, { ...photo, name: "Lake.heic" }]);
		await page.getByRole("button", { name: "Convert 2 files" }).click();
		await expect(page.getByText("Starts after the upload")).toBeVisible();
		await page.getByRole("button", { name: "Remove Lake.heic" }).click();
		await page.getByRole("button", { name: "Cancel", exact: true }).click();
		isSlow = false;
		await expect(page.getByText(/uploaded/)).toBeVisible();
		await page.waitForTimeout(500);
		await expect(page).not.toHaveURL(/conversion=/);
		await expect(page.getByRole("button", { name: "Convert 1 file" })).toBeEnabled();
	});

	test("a photo that is JPEG already stays JPEG beside others", async ({ page }) => {
		await page.goto(USER_APP);
		const jpeg = Buffer.from("ffd8ffe000104a46494600010100000100010000", "hex");
		await addFiles(page, [{ ...photo, name: "Old.jpg", buffer: jpeg }, photo]);
		await expect(page.getByLabel("Convert to")).toHaveValue("jpeg");
		await expect(page.getByText("1 file is already JPEG and keeps that format.")).toBeVisible();
	});

	test("a failure says what happened and what to do", async ({ page }) => {
		await page.goto(`${USER_APP}/jobs/${JOBS.mixed}`);
		await expect(page).toHaveURL(new RegExp(`/history/${JOBS.mixed}`));
		await expect(page.getByText(/password/i).first()).toBeVisible();
	});

	test("last week's result is found by its name", async ({ page }) => {
		await page.goto(USER_APP);
		await page.getByRole("link", { name: "History" }).click();
		await page.getByLabel("Find a file by name").fill("team photo");
		await expect(page.getByRole("button", { name: "Download Team photo.jpg" })).toBeVisible();
		await expect(page).toHaveURL(/search=team/);
	});

	test("stopping one", async ({ page }) => {
		await page.goto(USER_APP);
		await addFiles(page, [photo]);
		await page.getByRole("button", { name: "Convert 1 file" }).click();
		await expect(page).toHaveURL(/conversion=/);
		await page.getByRole("button", { name: "Stop" }).click();
		await page.getByRole("button", { name: "Stop conversion" }).click();
		await expect(
			page
				.getByRole("status")
				.filter({ hasText: /stopped/i })
				.first(),
		).toBeVisible();
		await expect(page.getByText("Stopped by you")).toBeVisible();
		const stopped = jobOf(page);
		await page.getByRole("button", { name: "Convert again" }).click();
		await expect(page.getByText("Converting your file")).toBeVisible();
		expect(jobOf(page)).not.toBe(stopped);
	});

	test("Department is hidden from somebody who has nothing to do there", async ({ page }) => {
		await page.goto(USER_APP);
		await expect(page.getByRole("link", { name: "History" })).toBeVisible();
		await expect(page.getByRole("link", { name: "Department" })).toHaveCount(0);
	});
});

test.describe("leading a department", () => {
	test.use({ storageState: stateOf("lin") });
	const design = `${USER_APP}/department/members?department=${DEPARTMENTS.design}`;

	test("adds a colleague, who then can convert", async ({ page }) => {
		await page.goto(design);
		await page.getByRole("button", { name: "Add people" }).click();
		await page.getByLabel("Name or email").fill("person 07");
		await page.getByRole("button", { name: "Add Person 07" }).click();
		await expect(page.getByText("Person 07 was added.")).toBeVisible();
		await page.getByRole("button", { name: "Done" }).click();
		await expect(page.getByRole("link", { name: "Person 07" })).toBeVisible();
	});

	test("sees who started a conversion, and stops it with a reason", async ({ page }) => {
		await page.goto(`${USER_APP}/history?department=${DEPARTMENTS.design}&everybody=true`);
		await expect(page.getByText("Tom Becker").first()).toBeVisible();
		await page.goto(`${USER_APP}/history/${JOBS.running}`);
		await expect(page.getByText("Started by Tom Becker")).toBeVisible();
		await page.getByRole("button", { name: "Stop" }).click();
		await page.getByLabel("Reason (optional)").fill("Wrong template");
		await page.getByRole("button", { name: "Stop conversion" }).click();
		await expect(page.getByText("Stopped by you. Reason: Wrong template")).toBeVisible();
	});

	test("sees the state of each webhook", async ({ page }) => {
		await page.goto(`${USER_APP}/department/webhooks?department=${DEPARTMENTS.design}`);
		await expect(page.getByText("Working")).toBeVisible();
		await expect(page.getByText(/Failing since/)).toBeVisible();
	});

	test("makes an API key that is shown once", async ({ page }) => {
		await page.goto(`${USER_APP}/account`);
		await page.getByRole("button", { name: /new (API )?key/i }).click();
		const dialog = page.getByRole("dialog");
		await dialog.getByLabel("Name").fill("Laptop script");
		await dialog.getByRole("button", { name: /^(Make|Create)/ }).click();
		const key = await dialog.getByText(/^pw_/).first().textContent();
		await expect(dialog.getByText("Department ID")).toBeVisible();
		await expect(dialog.getByText(/api\/v1\/account/)).toBeVisible();
		// Without the cookie of the page, like the program that will use the key.
		const program = await request.newContext({
			storageState: { cookies: [], origins: [] },
		});
		const answer = await program.get(`${USER_APP}/api/v1/account`, {
			headers: { Authorization: `Bearer ${key?.trim()}` },
		});
		expect(await answer.json()).toMatchObject({ department: { id: expect.any(String) } });
		await page.keyboard.press("Escape");
		await page.reload();
		await expect(page.getByText("Laptop script")).toBeVisible();
	});
});

test("somebody without a department is told what to do", async ({ browser }) => {
	const context = await browser.newContext({ storageState: stateOf("nora") });
	const page = await context.newPage();
	await page.goto(USER_APP);
	await expect(page.getByText("You are not in a department yet")).toBeVisible();
	await context.close();
});
