import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		include: ["src/**/*.test.ts"],
		setupFiles: ["src/test/setup.ts"],
		// Every worker runs its own Postgres; one per core can exhaust memory.
		maxWorkers: 2,
		// Each test migrates a new database, which takes seconds on a busy machine.
		testTimeout: 30_000,
		hookTimeout: 60_000,
		// Tests never touch the docker-compose database - they run against PGlite, an
		// in-process Postgres. These values only exist to satisfy env validation.
		env: {
			NODE_ENV: "test",
			PORT: "3000",
			// The logging middleware still runs, it just does not print. Set this to
			// "debug" when a test fails and you want to see what the server saw.
			LOG_LEVEL: "silent",
			SERVICE_NAME: "paperwasp-test",
			DATABASE_URL: "postgres://unused:unused@localhost:5432/unused",
			CORS_ORIGIN: "http://localhost:5173",
			// A throwaway signing key. It has to be random-looking, not just long -
			// lacewing's entropy check has no test-mode bypass, which is the point.
			JWT_SECRET: "KxTa6t5hnM9lWSWZclyiVjcc+E+s7smif8Tvvrorh0TgxU5lzqpu1AsVsQTjMMZb",
			ACCESS_TOKEN_MINUTES: "15",
			SESSION_HOURS: "8",
			SECRET_KEY: "q83vEjRWeJCrze8SNFZ4kKvN7xI0VniQq83vEjRWeJA=",
			JWT_ISSUER: "http://localhost:3000",
			JWT_AUDIENCE: "http://localhost:3000/trpc",
			COOKIE_SAME_SITE: "lax",
		},
		coverage: {
			provider: "v8",
			include: ["src/**/*.ts"],
			exclude: ["src/**/*.test.ts", "src/test/**"],
		},
	},
});
