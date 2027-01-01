import { describeRoutes } from "../registry";
import { HealthView } from "../schemas";

describeRoutes([
	{
		method: "get",
		path: "/health",
		operationId: "getHealth",
		summary: "Liveness: the process is up. Touches no dependency.",
		description:
			"Readiness - whether Postgres answers - is /ready on METRICS_PORT, which is not public.",
		tags: ["Health"],
		access: "open",
		responses: {
			200: { description: "The process is serving.", schema: HealthView },
		},
	},
]);
