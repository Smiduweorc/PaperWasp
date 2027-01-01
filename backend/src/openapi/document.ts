import type { Type } from "arktype";
import { REST_PREFIX } from "../rest/prefix";
import { type ApiResponse, type ApiRoute, type HttpMethod, namedComponents } from "./registry";

type JsonSchema = Record<string, unknown>;
type SecurityRequirement = Record<string, string[]>;

/** 3.1, because arktype's toJsonSchema() writes JSON Schema 2020-12, which 3.0 does not support. */
const OPENAPI_VERSION = "3.1.2";

/**
 * One arktype schema as an OpenAPI schema object, from its input side.
 *
 * A `.narrow()` has no JSON Schema form and appears only through its description, so one without
 * `.describe()` fails the build.
 */
export function toSchemaObject(schema: Type): JsonSchema {
	const { $schema: _dialect, ...rest } = schema.in.toJsonSchema({
		fallback: {
			predicate: (ctx) => {
				if (!ctx.base.description) {
					throw new Error(
						"A .narrow() refinement has no description; add .describe() so the document can state the rule.",
					);
				}

				return ctx.base;
			},
		},
	}) as JsonSchema;

	return rest;
}

/**
 * Replaces every subtree that equals a named component with a $ref to it, because arktype writes
 * nested schemas inline. `skip` keeps a component from referring to itself.
 */
function withRefs(node: unknown, rendered: ReadonlyMap<string, string>, skip?: string): unknown {
	const text = JSON.stringify(node);

	for (const [id, json] of rendered) {
		if (id !== skip && json === text) return { $ref: `#/components/schemas/${id}` };
	}

	if (Array.isArray(node)) return node.map((item) => withRefs(item, rendered, skip));

	if (node && typeof node === "object") {
		return Object.fromEntries(
			Object.entries(node).map(([key, value]) => [key, withRefs(value, rendered, skip)]),
		);
	}

	return node;
}

const ACCESS_COOKIE_ALTERNATIVE = { accessCookie: [] };
const CSRF_PAIR = { csrfCookie: [], csrfHeader: [] };

/**
 * The credentials of a route that needs some. One of the alternatives is enough, with every scheme
 * in it. With the cookie, a request other than GET also needs the CSRF pair.
 */
const securityFor = (method: HttpMethod): SecurityRequirement[] => [
	{ bearerAuth: [] },
	{ ...ACCESS_COOKIE_ALTERNATIVE, ...(method !== "get" && CSRF_PAIR) },
];

const SECURITY_SCHEMES = {
	accessCookie: {
		type: "apiKey",
		in: "cookie",
		name: "access_token",
		description:
			"The access token (a lacewing at+jwt, HS256), set httpOnly, Secure and SameSite by the auth routes. Browsers send it by themselves. When a bearer header arrives too, the cookie is used.",
	},
	bearerAuth: {
		type: "http",
		scheme: "bearer",
		bearerFormat: "JWT",
		description:
			"The same access token in `Authorization: Bearer <token>` (RFC 6750), for callers other than browsers.",
	},
	refreshCookie: {
		type: "apiKey",
		in: "cookie",
		name: "refresh_token",
		description:
			"A refresh token that works once, httpOnly. Only refreshing and signing out read it.",
	},
	csrfCookie: {
		type: "apiKey",
		in: "cookie",
		name: "csrf_token",
		description:
			"The CSRF token of the session, which scripts can read. A request with two csrf_token cookies is refused.",
	},
	csrfHeader: {
		type: "apiKey",
		in: "header",
		name: "x-csrf-token",
		description:
			"Must equal the csrf_token cookie on every non-GET request whose access token came in the cookie. Missing or different is a 403 before the body is read.",
	},
} as const;

const ERROR_REF = { $ref: "#/components/schemas/Error" };

function operationFor(route: ApiRoute, rendered: ReadonlyMap<string, string>) {
	const schemaOf = (schema: Type) => withRefs(toSchemaObject(schema), rendered);

	const parameters = (["params", "query"] as const).flatMap((part) => {
		const schema = route[part];

		if (!schema) return [];

		const object = toSchemaObject(schema) as {
			properties?: Record<string, JsonSchema>;
			required?: string[];
		};

		return Object.entries(object.properties ?? {}).map(([name, property]) => ({
			name,
			in: part === "params" ? "path" : "query",
			required: part === "params" || (object.required ?? []).includes(name),
			schema: withRefs(property, rendered),
		}));
	});

	// Any REST route can fail unexpectedly, and rest/errors.ts answers that with the Error
	// body. Routes outside the prefix (the health probe) do not go through that handler.
	const declared: Record<number, ApiResponse | string> = route.path.startsWith(REST_PREFIX)
		? {
				500: "An unexpected failure. The body carries only the requestId to quote.",
				...route.responses,
			}
		: route.responses;

	const responses = Object.fromEntries(
		Object.entries(declared).map(([status, response]) => {
			if (typeof response === "string") {
				return [
					status,
					{
						description: response,
						content: { "application/json": { schema: ERROR_REF } },
					},
				];
			}

			return [
				status,
				{
					description: response.description,
					...(response.setsCookies && {
						headers: {
							"Set-Cookie": {
								description: "The session cookies, set or cleared.",
								schema: { type: "string" },
							},
						},
					}),
					...(response.schema && {
						content: { "application/json": { schema: schemaOf(response.schema) } },
					}),
				},
			];
		}),
	);

	return {
		operationId: route.operationId,
		summary: route.summary,
		...(route.description && { description: route.description }),
		tags: [...route.tags],
		...(route.procedure && { "x-trpc-procedure": route.procedure }),
		...(route.signedIn && { security: securityFor(route.method) }),
		...(parameters.length > 0 && { parameters }),
		...(route.body && {
			requestBody: {
				required: true,
				content: { "application/json": { schema: schemaOf(route.body) } },
			},
		}),
		responses,
	};
}

/** `/api/v1/jobs/:id` to `/api/v1/jobs/{id}`. */
const openApiPath = (path: string) => path.replace(/:(\w+)/g, "{$1}");

/** `rpcOnly` names the tRPC procedures without a REST route, for the description. */
export function documentOf(routes: readonly ApiRoute[], rpcOnly: readonly string[]) {
	// Every named component as JSON text, the form withRefs compares against.
	const rendered = new Map(
		[...namedComponents()].map(([id, schema]) => [id, JSON.stringify(toSchemaObject(schema))]),
	);

	const schemas = Object.fromEntries(
		[...rendered].map(([id, json]) => [id, withRefs(JSON.parse(json), rendered, id)]),
	);

	const paths: Record<string, Record<string, unknown>> = {};

	for (const route of routes) {
		const key = openApiPath(route.path);

		paths[key] = { ...paths[key], [route.method]: operationFor(route, rendered) };
	}

	return {
		openapi: OPENAPI_VERSION,
		info: {
			title: "PaperWasp API",
			version: "1",
			description: [
				"The REST routes of PaperWasp, for programs. Each calls the same code as a tRPC procedure, which the operation names in x-trpc-procedure.",
				`Only available through tRPC, at /trpc: ${rpcOnly.join(", ")}.`,
				"Every error has the Error schema: a fixed code, a message, and the requestId, which is also in the server's log.",
			].join("\n\n"),
		},
		tags: [...new Set(routes.flatMap((route) => route.tags))].map((name) => ({ name })),
		paths,
		components: {
			schemas,
			securitySchemes: SECURITY_SCHEMES,
		},
	};
}
