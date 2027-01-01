import { describeOperations } from "../registry";
import { HealthView } from "../schemas";

export const healthDocs = describeOperations({
	getHealth: {
		summary: "Says that the process runs. Checks nothing else.",
		description:
			"/ready on METRICS_PORT, which is not public, says whether PostgreSQL answers.",
		tags: ["Health"],
		responses: {
			200: { description: "The process is serving.", schema: HealthView },
		},
	},
});
