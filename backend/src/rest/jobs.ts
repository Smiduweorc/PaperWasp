import { Elysia } from "elysia";
import type { AppDeps } from "../app";
import { GROUPS, OPTIONS } from "../conversions/catalogue";
import { resolveRequestAuth } from "../http/auth";
import { POLL_MS } from "../http/progress";
import { CreateJobInput, JobParams, ListJobsQuery, ListTasksQuery } from "../models/files";
import { jobDocs } from "../openapi/paths/jobs";
import type { ServiceCtx } from "../services/context";
import * as jobs from "../services/job.service";
import { EVENTS_AT_ONCE } from "../services/job.service";
import { restContext } from "./context";
import { REST_PREFIX } from "./prefix";

/** A client that reconnects goes on after its last event, so streams need not last. */
const STREAM_MS = 10 * 60_000;

/** Query strings hold text; the services want numbers and booleans. */
function listInput({ limit, everybody, ...rest }: { limit?: string; everybody?: string }) {
	return {
		...rest,
		...(limit && { limit: Number(limit) }),
		...(everybody && { everybody: true }),
	};
}

const frame = (event: string, data: unknown, id?: string) =>
	`${id ? `id: ${id}\n` : ""}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/** Reads the caller's session again for each message, so an ended one ends the stream. */
async function* progressStream(deps: AppDeps, ctx: ServiceCtx, request: Request, jobId: string) {
	const until = Date.now() + STREAM_MS;
	const { signal } = request;
	let after = request.headers.get("last-event-id") ?? undefined;
	let last = "";
	// A client may send anything here, and an unknown id would match nothing.
	if (after && !/^[0-9a-f-]{36}$/i.test(after)) after = undefined;

	while (!signal.aborted && Date.now() < until) {
		const { actor, service } = await resolveRequestAuth(deps.db, request, ctx.log, ctx.surface);
		if (!actor && !service) return;

		const { job, news } = await jobs.jobProgress({ ...ctx, actor, service }, jobId, after);
		for (const { id, type, data } of news) yield frame(type, data, id);
		after = news.at(-1)?.id ?? after;

		const now = JSON.stringify(job);
		yield now === last ? ": still here\n\n" : frame("job", job);
		last = now;

		if (job.status !== "active" && news.length < EVENTS_AT_ONCE) return;

		await (deps.progress?.next(jobId, signal) ?? Bun.sleep(POLL_MS));
	}
}

function toStream(frames: AsyncGenerator<string>): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();

	return new ReadableStream({
		async pull(controller) {
			const { done, value } = await frames.next();

			if (done) controller.close();
			else controller.enqueue(encoder.encode(value));
		},
		cancel: async () => void (await frames.return(undefined)),
	});
}

export function jobRoutes(deps: AppDeps) {
	return (
		new Elysia({ prefix: REST_PREFIX })
			.use(restContext(deps))

			// GET /api/v1/formats
			.get("/formats", () => ({ conversions: GROUPS, options: OPTIONS }), {
				detail: jobDocs.listFormats,
			})

			// POST /api/v1/jobs
			.post(
				"/jobs",
				({ ctx, body, request, set }) => {
					const idempotencyKey = request.headers.get("idempotency-key") ?? undefined;
					set.status = 202;

					return jobs.createJob(ctx, {
						...body,
						...(idempotencyKey && { idempotencyKey }),
					});
				},
				{ body: CreateJobInput, detail: jobDocs.createJob, signedIn: true },
			)

			// GET /api/v1/jobs?departmentId=...&cursor=...
			.get("/jobs", ({ ctx, query }) => jobs.listJobs(ctx, listInput(query)), {
				query: ListJobsQuery,
				detail: jobDocs.listJobs,
				signedIn: true,
			})

			// GET /api/v1/jobs/{id}
			.get("/jobs/:id", ({ ctx, params }) => jobs.getJob(ctx, params), {
				params: JobParams,
				detail: jobDocs.getJob,
				signedIn: true,
			})

			// GET /api/v1/jobs/{id}/tasks?cursor=...
			.get(
				"/jobs/:id/tasks",
				({ ctx, params, query }) => jobs.listTasks(ctx, { ...params, ...listInput(query) }),
				{
					params: JobParams,
					query: ListTasksQuery,
					detail: jobDocs.listTasks,
					signedIn: true,
				},
			)

			// POST /api/v1/jobs/{id}/cancel
			.post("/jobs/:id/cancel", ({ ctx, params }) => jobs.cancelJob(ctx, params), {
				params: JobParams,
				detail: jobDocs.cancelJob,
				signedIn: true,
			})

			// GET /api/v1/jobs/{id}/events - server-sent events
			.get(
				"/jobs/:id/events",
				async ({ ctx, params, request }) => {
					// Before the stream starts, so that "not found" is still a status code.
					await jobs.getJob(ctx, params);

					return new Response(toStream(progressStream(deps, ctx, request, params.id)), {
						headers: {
							"content-type": "text/event-stream",
							"cache-control": "no-store",
							// Nginx holds a response back until it is told not to.
							"x-accel-buffering": "no",
						},
					});
				},
				{ params: JobParams, detail: jobDocs.streamJob, signedIn: true },
			)
	);
}
