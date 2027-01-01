import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const API = process.env.API_URL ?? "http://localhost:3000";

/** The admin panel's page is admin.html, so the dev server has to fall back to that one. */
const adminPage: Plugin = {
	name: "paperwasp-admin-page",
	configureServer: (server) => {
		server.middlewares.use((request, _response, next) => {
			const wantsPage = request.headers.accept?.includes("text/html");
			if (wantsPage && !request.url?.startsWith("/api/")) request.url = "/admin.html";
			next();
		});
	},
};

/**
 * Two builds rather than one with two entries: the admin panel has its own address, and the
 * public one must not even hold its files.
 */
export default defineConfig(({ mode }) => {
	const isAdmin = mode === "admin";

	return {
		plugins: [react(), ...(isAdmin ? [adminPage] : [])],
		server: {
			port: isAdmin ? 5274 : 5273,
			strictPort: true,
			// One origin, as in production, where the backend serves these files itself.
			proxy: { "/trpc": API, "/api": API },
		},
		build: {
			outDir: isAdmin ? "dist/admin" : "dist/user",
			// The content security policy allows no fonts from data: addresses.
			assetsInlineLimit: 0,
			rolldownOptions: { input: isAdmin ? "admin.html" : "index.html" },
		},
	};
});
