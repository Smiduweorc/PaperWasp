import { Elysia } from "elysia";
import type { AppDeps } from "../app";
import { requireActor } from "../auth/authorize";
import { env } from "../config/env";
import { resolveRequestAuth, scopeOf } from "../http/auth";
import { csrfTokensMatch } from "../http/csrf";
import { requestContext } from "../http/request";
import { AppError } from "../lib/errors";
import type { ServiceCtx } from "../services/context";

/**
 * Gives every route `auth` and a ServiceCtx, `ctx`, and checks CSRF. `signedIn: true` makes a route
 * require a session.
 *
 * Runs before validation, as in tRPC, so a refused request learns nothing about the body's schema.
 * Unnamed, because Elysia runs a named plugin once, and a second app would get the first one's
 * database and logger.
 */
export function restContext({
	db,
	scoped,
	log: root,
	mailer,
	storage,
	surface = env.SURFACE,
}: AppDeps) {
	return (
		new Elysia()
			.use(requestContext)
			.derive({ as: "scoped" }, async ({ request, requestId }) => {
				const log = root.child({ requestId, transport: "rest" });
				const auth = await resolveRequestAuth(db, request, log, surface);
				const { actor, service, address } = auth;

				const ctx: ServiceCtx = {
					db: scoped?.(scopeOf(auth)) ?? db,
					mailer,
					storage,
					surface,
					actor,
					service,
					address,
					requestId,
					userAgent: request.headers.get("user-agent"),
					// The id and not the email, because logs are copied and kept.
					log: log.child({ userId: actor?.id, apiKeyId: service?.keyId }),
				};

				return { auth, ctx };
			})

			// As csrfGuard in trpc/trpc.ts. A hook, so that new routes have it too.
			.onTransform({ as: "scoped" }, ({ request, auth, ctx }) => {
				if (
					request.method !== "GET" &&
					auth.actorSource === "cookie" &&
					!csrfTokensMatch(auth.csrf.cookie, auth.csrf.header)
				) {
					ctx.log.warn(
						{ event: "csrf.denied" },
						"mutation refused: bad or missing CSRF token",
					);

					throw new AppError("FORBIDDEN", "CSRF token missing or invalid");
				}
			})

			// An early answer. The service calls requireActor again.
			.macro({
				signedIn: {
					// For the OpenAPI document, which adds the CSRF pair (openapi/document.ts).
					detail: { security: [{ bearerAuth: [] }, { accessCookie: [] }] },
					transform({ ctx }) {
						if (!ctx?.service) requireActor(ctx?.actor ?? null);
					},
				},
			})
	);
}
