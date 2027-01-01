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
import { healthRoutes, restRoutes } from "./rest";
import { httpErrors } from "./rest/errors";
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

/**
 * Mounted, because Elysia reads the body of a POST before a normal handler runs, and tRPC would
 * then find an empty stream.
 *
 * The mount removes the prefix, so `endpoint` has to be ""; with "/trpc" every call is a 404. It
 * also builds a new Request, so nothing set by Elysia's hooks arrives here, and the request id is
 * read from the header again.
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
			// The procedures log themselves. This is for what never reaches one: an unknown
			// procedure or a malformed body.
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

			// API description at /docs and /docs.json, outside production. src/openapi builds the
			// document from the routes, because the plugin knows neither our CSRF rule nor named
			// schemas. A test compares it with openapi.json.
			.use(
				openapi({
					enabled: env.NODE_ENV !== "production",
					path: "/docs",
					specPath: "/docs.json",
					// The plugin's type is OpenAPI 3.0. It passes this 3.1 document on unchanged.
					documentation: buildOpenApiDocument() as ElysiaOpenAPIConfig["documentation"],
					exclude: { paths: [/.*/] },
				}),
			)

			// A request id and an access line for each call. /trpc is left out, because it logs
			// each procedure.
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

			.use(healthRoutes())

			.use(webApp(surface, webRoot))

			// See trpcHandler.
			.mount("/trpc", trpcHandler(deps))
	);
}

export type App = ReturnType<typeof createApp>;
