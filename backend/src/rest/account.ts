import { Elysia } from "elysia";
import type { AppDeps } from "../app";
import { buildOpenApiDocument } from "../openapi";
import { accountDocs } from "../openapi/paths/account";
import { me } from "../services/account.service";
import { currentKey } from "../services/apiKey.service";
import { restContext } from "./context";
import { REST_PREFIX } from "./prefix";

export function accountRoutes(deps: AppDeps) {
	return (
		new Elysia({ prefix: REST_PREFIX })
			.use(restContext(deps))

			// GET /api/v1/account
			.get(
				"/account",
				({ ctx }) => (ctx.service ? currentKey(ctx.db, ctx.service) : me(ctx)),
				{ detail: accountDocs.getAccount, signedIn: true },
			)

			// GET /api/v1/openapi.json. Also in production, where the page at /docs is off.
			.get("/openapi.json", () => buildOpenApiDocument(), {
				detail: accountDocs.getDescription,
				signedIn: true,
			})
	);
}
