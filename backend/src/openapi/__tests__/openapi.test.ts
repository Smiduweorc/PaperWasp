import { readFileSync } from "node:fs";
import type { AnyProcedure } from "@trpc/server";
import { type } from "arktype";
import { beforeEach, describe, expect, it } from "vitest";
import { World } from "../../test/world";
import { appRouter } from "../../trpc/routers";
import { toSchemaObject } from "../document";
import { OPENAPI_PATH, renderOpenApi } from "../generate";
import { buildOpenApiDocument, describedRoutes, rpcOnly } from "../index";
import { checkResponse, violations } from "../responseCheck";

/** Registered routes that are not in the document. Each of them must exist. */
const NOT_DESCRIBED = [
	"OPTIONS /", // CORS preflight, from @elysiajs/cors
	"OPTIONS /*",
	"GET /docs", // the document itself
	"GET /docs.json",
	"ALL /trpc", // the tRPC mount; its procedures are RPC, not REST
	"ALL /trpc/*",
];

const key = (method: string, path: string) => `${method.toUpperCase()} ${path}`;

// Flat at run time, keyed "account.me", but typed as the nested router tree.
const procedures = appRouter._def.procedures as unknown as Record<string, AnyProcedure>;

describe("openapi description", () => {
	let world: World;

	beforeEach(async () => {
		world = await World.create();
	});

	it("describes exactly the routes Elysia registered", () => {
		const { app } = world;
		const registered = app.routes.map((route) => key(route.method, route.path));

		for (const excused of NOT_DESCRIBED) expect(registered).toContain(excused);

		const served = registered.filter((route) => !NOT_DESCRIBED.includes(route)).sort();
		const described = describedRoutes()
			.map((route) => key(route.method, route.path))
			.sort();

		expect(served).toEqual(described);
		// Two empty lists would be equal as well.
		expect(served.length).toBeGreaterThanOrEqual(2);
	});

	it("gives every route its own operationId", () => {
		const ids = describedRoutes().map((route) => route.operationId);

		expect(new Set(ids).size).toBe(ids.length);
	});

	it("validates each route with the input of its procedure", () => {
		for (const route of describedRoutes()) {
			if (!route.procedure) continue;

			const procedure = procedures[route.procedure];
			expect(procedure, route.procedure).toBeDefined();

			const [input] = procedure?._def.inputs ?? [];

			expect(input, route.procedure).toBe(route.body ?? route.params ?? route.query);
		}
	});

	it("names the procedures that have no REST route", () => {
		expect(rpcOnly()).toContain("session.start");
		expect(rpcOnly()).not.toContain("files.createUpload");
	});

	it("puts every refinement's description in the document", () => {
		const document = JSON.stringify(buildOpenApiDocument());
		const refinements: string[] = [];

		// In arktype's JSON, a `.narrow()` is a `predicate` node, and `meta` is its description.
		const walk = (node: unknown): void => {
			if (!node || typeof node !== "object") return;

			const { predicate } = node as { predicate?: { meta?: unknown }[] };

			for (const check of predicate ?? []) {
				expect(typeof check.meta, "a .narrow() without .describe()").toBe("string");
				refinements.push(check.meta as string);
			}

			for (const child of Object.values(node)) walk(child);
		};

		for (const route of describedRoutes()) {
			for (const schema of [route.params, route.query, route.body]) walk(schema?.json);
		}

		for (const description of refinements) expect(document).toContain(description);
	});

	it("refuses to render a refinement nobody described", () => {
		const described = type("string")
			.narrow((value) => value.trim() === value)
			.describe("no leading or trailing spaces");
		const silent = type("string").narrow((value) => value.trim() === value);

		expect(toSchemaObject(described).description).toBe("no leading or trailing spaces");
		expect(() => toSchemaObject(silent)).toThrow(/describe/);
	});

	it("answers anonymous callers exactly as each route says", async () => {
		// Every route, called with no credentials and an input that would not validate.
		// Routes with signedIn must stop at 401 before they read it, as protectedProcedure does.
		for (const route of describedRoutes()) {
			const path = route.path.replace(/:\w+/g, "not-a-uuid");
			const response = await world.app.handle(
				new Request(`http://localhost${path}`, {
					method: route.method.toUpperCase(),
					...(route.method !== "get" && {
						headers: { "content-type": "application/json" },
						body: "{}",
					}),
				}),
			);
			expect(response.status === 401, `${route.operationId} -> ${response.status}`).toBe(
				route.signedIn,
			);
		}
	});

	it("serves at /docs.json exactly the document it commits", async () => {
		// The plugin adds its own findings to what it is given, unless every path is excluded.
		const response = await world.app.handle(new Request("http://localhost/docs.json"));

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual(JSON.parse(renderOpenApi()));
	});

	it("matches the committed openapi.json", () => {
		const committed = readFileSync(OPENAPI_PATH, "utf8").replace(/\r\n/g, "\n");

		// On failure: `bun run openapi` and commit the result.
		expect(committed).toBe(renderOpenApi());
	});
});

describe("response check", () => {
	it("flags a body that disagrees with the description", async () => {
		const request = new Request("http://localhost/api/v1/account");

		await checkResponse(request, Response.json({ id: "nope" }, { status: 200 }));
		await checkResponse(request, Response.json({ error: "flat" }, { status: 401 }));
		await checkResponse(request, Response.json({}, { status: 418 }));
		await checkResponse(
			new Request("http://localhost/api/v1/nowhere"),
			new Response("", { status: 200 }),
		);

		const found = violations.splice(0);

		expect(found).toHaveLength(4);
		expect(found[0]).toMatch(/^GET \/api\/v1\/account -> 200: .*id must be a UUID/s);
		expect(found[1]).toMatch(/-> 401: error must be an object/);
		expect(found[2]).toMatch(/-> 418: status not in the description/);
		expect(found[3]).toMatch(/no route describes this/);
	});
});
