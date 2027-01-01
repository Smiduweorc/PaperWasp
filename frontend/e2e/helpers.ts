import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { TOTP } from "otpauth";
import { PEOPLE, type PersonKey } from "./people.ts";

const MAIL = process.env.MAIL_URL ?? "http://localhost:8025";
export const USER_APP = process.env.USER_URL ?? "http://localhost:3200";
export const ADMIN_PANEL = process.env.ADMIN_URL ?? "http://localhost:3201";

interface Mail {
	ID: string;
	Created: string;
	Snippet: string;
}

/** The newest code sent to this address after `since`. */
export async function mailedCode(email: string, since: number): Promise<string> {
	for (let tries = 0; tries < 40; tries++) {
		const answer = await fetch(
			`${MAIL}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`,
		);
		const { messages } = (await answer.json()) as { messages: Mail[] };
		const mail = messages.find(({ Created }) => Date.parse(Created) >= since - 1_000);
		const code = mail && /\b(\d{8}|\d{4} \d{4})\b/.exec(mail.Snippet)?.[1];
		if (code) return code.replace(" ", "");
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	throw new Error(`No code arrived for ${email}.`);
}

export async function signIn(page: Page, person: PersonKey): Promise<void> {
	const { email } = PEOPLE[person];
	const since = Date.now();
	await page.getByLabel("Work email").fill(email);
	await page.getByRole("button", { name: "Continue" }).click();
	const field = page.getByLabel("Code from the email");
	await field.waitFor();
	await field.fill(await mailedCode(email, since));
}

/** What the browser of a person remembers after signing in. */
export const stateOf = (name: string): string => `${import.meta.dirname}/.auth/${name}.json`;

const STEP_MS = 30_000;
let lastStep = 0;

/** The server takes each code once, so the next one may have to be waited for. */
async function authenticatorCode(person: PersonKey): Promise<string> {
	const secret = readFileSync(stateOf(`${person}-secret`), "utf8");
	while (Math.floor(Date.now() / STEP_MS) <= lastStep) {
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
	lastStep = Math.floor(Date.now() / STEP_MS);

	return new TOTP({ secret }).generate();
}

/** Fills whichever code fields are on the screen. */
export async function enterCodes(page: Page, person: PersonKey, since: number): Promise<void> {
	const email = page.getByLabel("Code from the email");
	const authenticator = page.getByLabel("Code from your authenticator app");
	await email.or(authenticator).first().waitFor();
	if (
		await authenticator
			.isVisible()
			.then((shown) => shown && existsSync(stateOf(`${person}-secret`)))
	) {
		await authenticator.fill(await authenticatorCode(person));
	}
	if (await email.isVisible()) {
		await email.fill(await mailedCode(PEOPLE[person].email, since));
		const confirm = page.getByRole("button", { name: "Confirm" });
		if (await confirm.isVisible()) await confirm.click();
	}
}

/** Plays the workers, see act.ts. In backend/, because Bun reads the storage's settings there. */
export const act = (what: "convert" | "fail", jobId: string): string =>
	execFileSync("bun", [`${import.meta.dirname}/act.ts`, what, jobId], {
		cwd: `${import.meta.dirname}/../../backend`,
		encoding: "utf8",
	});
