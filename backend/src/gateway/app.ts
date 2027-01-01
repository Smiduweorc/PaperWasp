import { Elysia } from "elysia";
import { parseBearer } from "lacewing";
import { requestContext } from "../http/request";
import { observeRequest } from "../lib/metrics";
import { TaskParams } from "../models/worker";
import { httpErrors } from "../rest/errors";
import { claimTask, finishTask, type GatewayDeps, heartbeat, startOutput } from "./tasks";

/** For workers only. Its address must not be reachable from anywhere else. */
export function createGateway(deps: GatewayDeps) {
	const callOf = (request: Request, taskId: string, requestId: string) => ({
		taskId,
		token: parseBearer(request),
		requestId,
	});
	const params = { params: TaskParams };

	return (
		new Elysia({ serve: { maxRequestBodySize: 2 * 1024 * 1024 } })
			.use(requestContext)
			.use(httpErrors(deps.log))
			.onAfterResponse(({ request, set, route, startedAt }) =>
				observeRequest(
					route || "none",
					request.method,
					Number(set.status ?? 200),
					startedAt,
				),
			)
			.get("/health", () => ({ status: "ok" }))

			// POST /tasks/{taskId}/claim
			.post(
				"/tasks/:taskId/claim",
				({ request, params: { taskId }, body, requestId }) =>
					claimTask(deps, callOf(request, taskId, requestId), body),
				params,
			)

			// POST /tasks/{taskId}/heartbeat
			.post(
				"/tasks/:taskId/heartbeat",
				({ request, params: { taskId }, body, requestId }) =>
					heartbeat(deps, callOf(request, taskId, requestId), body),
				params,
			)

			// POST /tasks/{taskId}/output
			.post(
				"/tasks/:taskId/output",
				({ request, params: { taskId }, body, requestId }) =>
					startOutput(deps, callOf(request, taskId, requestId), body),
				params,
			)

			// POST /tasks/{taskId}/finish
			.post(
				"/tasks/:taskId/finish",
				({ request, params: { taskId }, body, requestId }) =>
					finishTask(deps, callOf(request, taskId, requestId), body),
				params,
			)
	);
}
