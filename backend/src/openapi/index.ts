import type { Type } from "arktype";
import type { AppDeps } from "../app";
import { healthRoutes, restRoutes } from "../rest";
import { appRouter } from "../trpc/routers";
import { documentOf } from "./document";
import { type ApiRoute, type HttpMethod, operationOf } from "./registry";

interface Hooks {
	/** `signedIn` in rest/context.ts sets `security`. */
	detail?: { operationId?: string; security?: unknown };
	params?: Type;
	query?: Type;
	body?: Type;
}

let routes: readonly ApiRoute[] | undefined;
let document: ReturnType<typeof documentOf> | undefined;

/** The REST routes as Elysia knows them, with the description each one points to. */
export function describedRoutes(): readonly ApiRoute[] {
	// Nothing is called here, so the routes need no database.
	const registered = () => [...healthRoutes().routes, ...restRoutes({} as AppDeps).routes];

	routes ??= registered().map(({ method, path, hooks }) => {
		const { detail, params, query, body } = hooks as Hooks;
		const operationId = detail?.operationId ?? "";
		const operation = operationOf(operationId);

		if (!operation) throw new Error(`${method} ${path} has no description.`);

		return {
			...operation,
			method: method.toLowerCase() as HttpMethod,
			path,
			operationId,
			signedIn: detail?.security !== undefined,
			...(params && { params }),
			...(query && { query }),
			...(body && { body }),
		};
	});

	return routes;
}

/** Named in the document, because OpenAPI cannot describe them. */
export function rpcOnly(): string[] {
	const described = new Set(describedRoutes().map(({ procedure }) => procedure));

	return Object.keys(appRouter._def.procedures)
		.filter((name) => !described.has(name))
		.sort();
}

export function buildOpenApiDocument() {
	document ??= documentOf(describedRoutes(), rpcOnly());

	return document;
}
