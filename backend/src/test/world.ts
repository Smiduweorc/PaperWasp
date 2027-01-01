import { eq } from "drizzle-orm";
import { TOTP } from "otpauth";
import { createApp } from "../app";
import type { Surface } from "../config/surface";
import type { Database } from "../db";
import { roles, userRoles, users } from "../db/schema";
import { logger } from "../lib/logger";
import type { Mail } from "../lib/mailer";
import { checkResponse } from "../openapi/responseCheck";
import { createTestDatabase } from "./db";
import { MemoryStorage } from "./storage";

interface Reply {
	status: number;
	// biome-ignore lint/suspicious/noExplicitAny: a test reads whatever the server sent.
	data: any;
	error?: { message: string; data: { code: string; confirmationRequired: boolean } };
}

export const appCode = (secret: string, now = Date.now()) =>
	new TOTP({ secret }).generate({ timestamp: now });

/** A browser: keeps cookies, echoes the CSRF token, and speaks tRPC over HTTP. */
export class Browser {
	readonly cookies = new Map<string, string>();

	constructor(
		private readonly world: World,
		private readonly surface: Surface = "all",
	) {}

	async call(procedure: string, input?: unknown, method = "POST"): Promise<Reply> {
		const query =
			method === "GET" && input ? `?input=${encodeURIComponent(JSON.stringify(input))}` : "";
		const response = await this.world.serving(this.surface).handle(
			new Request(`http://localhost/trpc/${procedure}${query}`, {
				method,
				headers: {
					"content-type": "application/json",
					cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "),
					"x-csrf-token": this.cookies.get("csrf_token") ?? "",
				},
				...(method === "POST" && { body: JSON.stringify(input ?? {}) }),
			}),
		);

		for (const cookie of response.headers.getSetCookie()) {
			const [pair = ""] = cookie.split(";");
			const split = pair.indexOf("=");

			if (/Max-Age=0/i.test(cookie)) this.cookies.delete(pair.slice(0, split));
			else this.cookies.set(pair.slice(0, split), pair.slice(split + 1));
		}

		const body = (await response.json()) as {
			result?: { data: unknown };
			error?: Reply["error"];
		};

		return { status: response.status, data: body.result?.data, error: body.error };
	}

	get = (procedure: string, input?: unknown) => this.call(procedure, input, "GET");

	/** Fails the test when the call is refused. */
	async ok(procedure: string, input?: unknown) {
		const reply = await this.call(procedure, input);

		if (reply.status !== 200) throw new Error(`${procedure}: ${JSON.stringify(reply.error)}`);

		return reply.data;
	}

	/** The same cookies, also when sent to the other app. */
	copy(surface = this.surface): Browser {
		const copy = new Browser(this.world, surface);
		for (const [name, value] of this.cookies) copy.cookies.set(name, value);

		return copy;
	}
}

export class World {
	readonly mails: Mail[] = [];
	readonly storage = new MemoryStorage();
	readonly app: ReturnType<typeof createApp>;
	readonly #apps = new Map<Surface, ReturnType<typeof createApp>>();

	private constructor(readonly db: Database) {
		this.app = this.serving("all");
	}

	serving(surface: Surface): ReturnType<typeof createApp> {
		const app =
			this.#apps.get(surface) ??
			createApp({
				db: this.db,
				log: logger,
				storage: this.storage,
				mailer: { send: async (mail) => void this.mails.push(mail) },
				surface,
			});
		this.#apps.set(surface, app);

		return app;
	}

	static create = async () => new World(await createTestDatabase());

	/** The code in the last mail to this address. */
	mailedCode(email: string): string {
		const text = this.mails.findLast((mail) => mail.to === email)?.text ?? "";

		return /\b\d{8}\b/.exec(text)?.[0] ?? "";
	}

	async role(name: string) {
		const [role] = await this.db.select().from(roles).where(eq(roles.name, name));

		if (!role) throw new Error(`No role ${name}`);

		return role;
	}

	async person(email: string, ...roleNames: string[]): Promise<string> {
		const [user] = await this.db.insert(users).values({ email, name: email }).returning();

		if (!user) throw new Error("Insert returned no row");

		for (const name of roleNames) {
			const { id: roleId } = await this.role(name);
			await this.db.insert(userRoles).values({ userId: user.id, roleId });
		}

		return user.id;
	}

	async signIn(email: string, surface?: Surface): Promise<Browser> {
		const browser = new Browser(this, surface);
		const { challengeId } = await browser.ok("session.start", { email, method: "email" });
		await browser.ok("session.finish", { challengeId, code: this.mailedCode(email) });

		return browser;
	}

	/** Signed in with both kinds of code, as protected permissions need. */
	async signInFully(email: string, surface?: Surface) {
		const browser = await this.signIn(email, surface);
		const { secret } = await browser.ok("account.startAuthenticator");
		const { recoveryCodes } = await browser.ok("account.finishAuthenticator", {
			code: appCode(secret),
		});

		return { browser, secret: secret as string, recoveryCodes: recoveryCodes as string[] };
	}

	async rest(path: string, headers: Record<string, string> = {}): Promise<Response> {
		const request = new Request(`http://localhost${path}`, { headers });
		const response = await this.app.handle(request);
		await checkResponse(request, response.clone());

		return response;
	}
}
