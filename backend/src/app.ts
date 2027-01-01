import { cors } from "@elysiajs/cors";
import { type ElysiaOpenAPIConfig, openapi } from "@elysiajs/openapi";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { Elysia } from "elysia";
import { env } from "./config/env";
import type { Surface } from "./config/surface";
import type { Database } from "./db";
import type { Scope } from "./db/scope";
import type { ProgressHub } from "./http/progress";
import { requestContext } from "./http/request";
import { webApp } from "./http/web";
import { type Logger, requestIdFrom } from "./lib/logger";
import type { Mailer } from "./lib/mailer";
import { observeRequest } from "./lib/metrics";
import type { Storage } from "./lib/storage";
import { buildOpenApiDocument } from "./openapi";
import { accountRoutes } from "./rest/account";
import { httpErrors } from "./rest/errors";
import { fileRoutes } from "./rest/files";
import { jobRoutes } from "./rest/jobs";
import { webhookRoutes } from "./rest/webhooks";
import { createContextFactory } from "./trpc/context";
import { surfaces } from "./trpc/routers";

/** Handed in, so that tests can use their own database, log and mailbox. */
export interface AppDeps {
	db: Database;
	/** The same database for one caller. Left out in tests, which have no roles. */
	scoped?: (scope: Scope) => Database;
	log: Logger;
	mailer: Mailer;
	storage: Storage;
	/** Without it, live streams poll. */
	progress?: ProgressHub;
	/** Which procedures and routes exist here. */
	surface?: Surface;
	/** The folder of the built web app, if this process serves it. */
	webRoot?: string | undefined;
}

const restRoutes = (deps: AppDeps) =>
	new Elysia()
		.use(accountRoutes(deps))
		.use(fileRoutes(deps))
		.use(jobRoutes(deps))
		.use(webhookRoutes(deps));

/**
 * Everything under /trpc is handed to tRPC's fetch adapter.
 *
 * `.mount` hands over the untouched Request, which is what a tRPC mutation needs
 * - Elysia parses the body of a POST before a normal handler runs, and tRPC would
 * then find the stream already consumed.
 *
 * It also strips the prefix, so the adapter sees `/account.me`, not
 * `/trpc/account.me`. Hence `endpoint: ""` - tRPC slices the endpoint off the
 * path to find the procedure name, and there is nothing left to slice. Setting it
 * to "/trpc" here silently 404s every call.
 *
 * And it rebuilds the Request, so the object Elysia's hooks saw is not the one
 * arriving here: no per-request state can be handed across. The request id is
 * therefore re-derived from the header, which is the one thing that does survive.
 */
function trpcHandler(deps: AppDeps & { surface: Surface }) {
	const { log: root, surface } = deps;

	return (request: Request): Promise<Response> => {
		const requestId = requestIdFrom(request.headers.get("x-request-id"));
		const log = root.child({ requestId, transport: "trpc" });

		return fetchRequestHandler({
			endpoint: "",
			req: request,
			router: surfaces[surface],
			createContext: (options) => {
				options.resHeaders.set("x-request-id", requestId);

				return createContextFactory({ ...deps, requestId, log })(options);
			},
			// The per-procedure middleware logs everything that reaches a resolver.
			// This catches what does not: an unknown procedure, a malformed body.
			onError({ error, path }) {
				if (error.code === "INTERNAL_SERVER_ERROR") {
					log.error({ procedure: path ?? "<none>", err: error }, "trpc failed");
				} else {
					log.info({ procedure: path ?? "<none>", code: error.code }, "trpc rejected");
				}
			},
		});
	};
}

export function createApp({
	db,
	scoped,
	log: root,
	mailer,
	storage,
	progress,
	surface = env.SURFACE,
	webRoot = env.WEB_ROOT,
}: AppDeps) {
	const deps = { db, scoped, log: root, mailer, storage, progress, surface };

	return (
		// Enough for a job with thousands of files. Uploads go to the storage.
		new Elysia({ serve: { maxRequestBodySize: 1024 * 1024 } })
			.use(cors({ origin: env.CORS_ORIGIN, credentials: true }))

			// A Scalar page at /docs over the document at /docs.json, outside production. The
			// document is src/openapi/'s - the same one `bun run openapi` commits as
			// openapi.json - not the plugin's own: it can only infer Elysia routes, the
			// arktype-backed REST twins describe themselves through the registry, and tRPC is
			// RPC-only. So every route is excluded from inference and the plugin is handed the
			// whole document; the test suite holds /docs.json equal to openapi.json.
			.use(
				openapi({
					enabled: env.NODE_ENV !== "production",
					path: "/docs",
					specPath: "/docs.json",
					// The plugin types `documentation` as OpenAPI 3.0; this document is 3.1 (see
					// openapi/document.ts), which it passes through untouched.
					documentation: buildOpenApiDocument() as ElysiaOpenAPIConfig["documentation"],
					exclude: { paths: [/.*/] },
				}),
			)

			// Elysia's own surface: a request id per call, echoed back so a client can quote
			// it, and one access line. /trpc is skipped here - it logs itself, per procedure,
			// which is strictly more useful. See the note on `.mount` below.
			.use(requestContext)
			.use(httpErrors(root))
			.onAfterResponse(({ request, set, requestId, startedAt, path, route }) => {
				if (path.startsWith("/trpc")) return;

				observeRequest(
					route || "none",
					request.method,
					Number(set.status ?? 200),
					startedAt,
				);

				root.info(
					{
						requestId,
						transport: "http",
						method: request.method,
						path,
						status: set.status,
						durationMs: Math.round(performance.now() - startedAt),
					},
					"http",
				);
			})

			// REST, for systems. The admin panel has no use for it, so it is not there.
			.use(surface === "admin" ? new Elysia() : restRoutes(deps))

			// A plain Elysia route. Elysia and tRPC share the same server - use plain routes
			// for what a load balancer hits directly.
			.get("/health", () => ({ status: "ok", uptime: process.uptime() }))

			.use(webApp(surface, webRoot))

			// Mounted, so that tRPC gets the untouched Request.
			.mount("/trpc", trpcHandler(deps))
	);
}

export type App = ReturnType<typeof createApp>;
