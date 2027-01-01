import { join, normalize } from "node:path";
import { Elysia } from "elysia";
import { env } from "../config/env";

/**
 * Serves the built web app next to the API, so that a small installation needs no web
 * server of its own. One host for both also keeps the cookies on that host alone.
 */
const storage = new URL(env.S3_PUBLIC_ENDPOINT).origin;
const HEADERS = {
	"content-security-policy": [
		"default-src 'none'",
		"script-src 'self'",
		"style-src 'self'",
		"img-src 'self' data: blob:",
		"font-src 'self'",
		// Files go straight from the browser to storage.
		`connect-src 'self' ${storage}`,
		"manifest-src 'self'",
		"frame-ancestors 'none'",
		"base-uri 'none'",
		"form-action 'self'",
	].join("; "),
	"x-content-type-options": "nosniff",
	"referrer-policy": "no-referrer",
	"cross-origin-opener-policy": "same-origin",
	"permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()",
	...(env.NODE_ENV === "production" && {
		"strict-transport-security": "max-age=63072000; includeSubDomains",
	}),
};

/** Vite puts a hash in these names, so a changed file has a new one. */
const FOREVER = "public, max-age=31536000, immutable";

async function respond(root: string, path: string, page: string): Promise<Response> {
	const wanted = normalize(decodeURIComponent(path));
	const file = Bun.file(join(root, wanted));
	const other = page === "index.html" ? "admin.html" : "index.html";

	if (wanted !== "/" && wanted !== `/${other}` && (await file.exists())) {
		const cache = wanted.startsWith("/assets/") ? FOREVER : "no-cache";

		return new Response(file, { headers: { ...HEADERS, "cache-control": cache } });
	}

	// A missing asset is an error; any other path is a page that the web app knows.
	if (/\.\w+$/.test(wanted)) return new Response("Not found", { status: 404, headers: HEADERS });

	return new Response(Bun.file(join(root, page)), {
		headers: { ...HEADERS, "cache-control": "no-cache" },
	});
}

export function webApp(surface: "user" | "admin" | "all", root: string | undefined) {
	if (!root) return new Elysia();

	// Not get(): Elysia tries that before the mount of /trpc, however exact the path.
	return new Elysia().all("/*", async ({ request, status }) => {
		const { pathname } = new URL(request.url);
		const reads = request.method === "GET" || request.method === "HEAD";

		if (!reads || pathname.startsWith("/api/")) return status(404);

		try {
			return await respond(root, pathname, surface === "admin" ? "admin.html" : "index.html");
		} catch {
			return status(400);
		}
	});
}
