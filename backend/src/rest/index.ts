import { Elysia } from "elysia";
import type { AppDeps } from "../app";
import { healthDocs } from "../openapi/paths/health";
import { accountRoutes } from "./account";
import { fileRoutes } from "./files";
import { jobRoutes } from "./jobs";
import { webhookRoutes } from "./webhooks";

export const healthRoutes = () =>
	new Elysia().get("/health", () => ({ status: "ok", uptime: process.uptime() }), {
		detail: healthDocs.getHealth,
	});

export const restRoutes = (deps: AppDeps) =>
	new Elysia()
		.use(accountRoutes(deps))
		.use(fileRoutes(deps))
		.use(jobRoutes(deps))
		.use(webhookRoutes(deps));
