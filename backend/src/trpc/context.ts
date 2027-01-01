import type { FetchCreateContextFnOptions } from "@trpc/server/adapters/fetch";
import type { Surface } from "../config/surface";
import type { Database } from "../db";
import type { Scope } from "../db/scope";
import { type RequestAuth, resolveRequestAuth, scopeOf } from "../http/auth";
import type { Logger } from "../lib/logger";
import type { Mailer } from "../lib/mailer";
import type { Storage } from "../lib/storage";
import type { ServiceCtx } from "../services/context";

/** Extends ServiceCtx, so a procedure hands `ctx` straight to a service. */
export interface Context extends ServiceCtx, Omit<RequestAuth, "actor" | "service" | "address"> {
	req: Request;
	resHeaders: Headers;
	/** Shared with the access log and returned to the client on an error. */
	requestId: string;
}

export interface ContextDeps {
	db: Database;
	scoped?: (scope: Scope) => Database;
	requestId: string;
	log: Logger;
	mailer: Mailer;
	storage: Storage;
	surface: Surface;
}

export function createContextFactory({
	db,
	scoped,
	requestId,
	log,
	mailer,
	storage,
	surface,
}: ContextDeps) {
	return async ({ req, resHeaders }: FetchCreateContextFnOptions): Promise<Context> => {
		const auth = await resolveRequestAuth(db, req, log, surface);

		return {
			db: scoped?.(scopeOf(auth)) ?? db,
			mailer,
			storage,
			surface,
			userAgent: req.headers.get("user-agent"),
			req,
			resHeaders,
			...auth,
			requestId,
			// The id and not the email, because logs are copied and kept.
			log: auth.actor ? log.child({ userId: auth.actor.id }) : log,
		};
	};
}
