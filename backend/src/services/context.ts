import type { Access, Permission } from "../auth/permissions";
import type { Surface } from "../config/surface";
import type { Database } from "../db";
import type { Logger } from "../lib/logger";
import type { Mail, Mailer } from "../lib/mailer";
import type { Storage } from "../lib/storage";

/** Who is calling, read from the database for each request. */
export interface Actor {
	id: string;
	email: string;
	sessionId: string;
	access: Access;
	/** When each kind of code was last entered in this session. */
	emailCodeAt: Date | null;
	authenticatorAt: Date | null;
}

/** A call with an API key, for a system or for the person who made it. */
export interface ServiceCaller {
	/** Exactly one of the two is set. */
	serviceAccountId: string | null;
	userId: string | null;
	keyId: string;
	departmentId: string;
	permissions: readonly Permission[];
}

/** All a service knows about a call. Every service function is `fn(ctx, input)`. */
export interface ServiceCtx {
	db: Database;
	log: Logger;
	surface: Surface;
	mailer: Mailer;
	/** Only the processes that handle files have one. */
	storage?: Storage;
	/** Null for an anonymous caller. */
	actor: Actor | null;
	/** Set instead of `actor` when an API key was used. */
	service?: ServiceCaller | null;
	/** The network address of the caller. */
	address?: string | null;
	requestId: string;
	userAgent: string | null;
}

/**
 * Not awaited: a slow mail server must not hold the request, and the time taken would
 * tell a stranger whether the address has an account.
 */
export function sendMail(ctx: ServiceCtx, mail: Mail): void {
	ctx.mailer.send(mail).catch((err: unknown) => {
		ctx.log.error({ event: "mail.failed", err }, "email not sent");
	});
}

export function storageOf(ctx: ServiceCtx): Storage {
	if (!ctx.storage) throw new Error("This process was started without file storage");

	return ctx.storage;
}
