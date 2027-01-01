import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { Transaction } from "../auth/revocation";
import type { Database } from "../db";
import { deliveries, events, webhookEndpoints } from "../db/schema";
import type { Logger } from "../lib/logger";
import { count } from "../lib/metrics";
import { writeAudit } from "../services/audit.service";
import { buildRequest, type Job, type OutgoingRequest } from "./message";
import { ATTEMPTS_MAX, nextAttemptAt, parseRetryAfterMs } from "./schedule";
import {
	isSuccess,
	ProxyUnavailableError,
	RefusedAddressError,
	type Reply,
	type Transport,
} from "./transport";

const PROXY_PAUSE_MS = 60_000;
const DISABLE_AFTER_MS = 3 * 24 * 60 * 60_000;
const ERROR_CHARS_MAX = 500;
const GONE = 410;

export interface DeliverDeps {
	db: Database;
	log: Logger;
	send: Transport;
	/** Where the web app is, for links in Discord messages. */
	webUrl: string;
	/** For tests. */
	random?: () => number;
	now?: () => Date;
}

interface Failure {
	status: number | null;
	error: string;
	retryAfterMs: number;
}

async function load(db: Database, deliveryId: string): Promise<Job | undefined> {
	const [job] = await db
		.select({ delivery: deliveries, event: events, endpoint: webhookEndpoints })
		.from(deliveries)
		.innerJoin(events, eq(events.id, deliveries.eventId))
		.innerJoin(webhookEndpoints, eq(webhookEndpoints.id, deliveries.endpointId))
		.where(eq(deliveries.id, deliveryId));

	return job;
}

/**
 * Takes the delivery and returns the number of this attempt, or null when it is finished or
 * another Notifier has it. Queued without `queuedAt` means claimed, at `nextAttemptAt`; the
 * Dispatcher sends it again if the Notifier dies before it records a result.
 */
async function claim(db: Database, deliveryId: string, now: Date): Promise<number | null> {
	const [row] = await db
		.update(deliveries)
		.set({
			attempts: sql`${deliveries.attempts} + 1`,
			queuedAt: null,
			nextAttemptAt: now,
		})
		.where(
			and(
				eq(deliveries.id, deliveryId),
				eq(deliveries.status, "queued"),
				isNotNull(deliveries.queuedAt),
			),
		)
		.returning({ attempts: deliveries.attempts });

	return row?.attempts ?? null;
}

/** A receiver may repeat its own address, token included, in an error page. */
function excerpt(body: string, url: string): string {
	const { pathname, search } = new URL(url);
	const tokens = `${pathname}${search}`.split(/[/?&=]/).filter((part) => part.length >= 8);
	const text = tokens.reduce((rest, token) => rest.replaceAll(token, "[hidden]"), body);

	// Postgres refuses NUL in text.
	return text.replace(/\p{C}+/gu, " ").trim();
}

/** In our own words: an error from the network layer can contain the address. */
function describeError(error: unknown): string {
	const { name, code, message } = error as NodeJS.ErrnoException;

	if (error instanceof RefusedAddressError) return "This address is not allowed.";
	if (name === "TimeoutError" || name === "AbortError") return "No answer within 15 seconds.";
	if (code === "ERR_PROXY_TUNNEL") {
		return /\b407\b/.test(message)
			? "PaperWasp may not send to this address. Addresses inside your network have to be allowed by whoever runs the server."
			: "Could not connect to this address.";
	}

	return `Could not connect (${typeof code === "string" ? code : "unknown error"}).`;
}

function failureOf(reply: Reply, url: string, now: Date): Failure {
	const text = excerpt(reply.body, url);

	return {
		status: reply.status,
		error: `HTTP ${reply.status}${text && `: ${text}`}`.slice(0, ERROR_CHARS_MAX),
		retryAfterMs: parseRetryAfterMs(reply.retryAfter, now),
	};
}

/** Only the attempt that holds the claim may write its result. */
const heldBy = (deliveryId: string, attempt: number) =>
	and(
		eq(deliveries.id, deliveryId),
		eq(deliveries.status, "queued"),
		eq(deliveries.attempts, attempt),
	);

async function recordSuccess(db: Database, job: Job, attempt: number, status: number, now: Date) {
	await db.transaction(async (tx) => {
		await tx
			.update(webhookEndpoints)
			.set({ failingSince: null })
			.where(
				and(
					eq(webhookEndpoints.id, job.endpoint.id),
					isNotNull(webhookEndpoints.failingSince),
				),
			);
		await tx
			.update(deliveries)
			.set({
				status: "delivered",
				lastStatusCode: status,
				lastError: null,
				finishedAt: now,
			})
			.where(heldBy(job.delivery.id, attempt));
	});
}

async function disableEndpoint(tx: Transaction, job: Job, reason: string, now: Date) {
	const [disabled] = await tx
		.update(webhookEndpoints)
		.set({ disabledAt: now, disabledReason: reason })
		.where(and(eq(webhookEndpoints.id, job.endpoint.id), isNull(webhookEndpoints.disabledAt)))
		.returning({ id: webhookEndpoints.id });

	if (!disabled) return;

	await writeAudit(
		tx,
		{ actor: null, requestId: `delivery-${job.delivery.id}` },
		{
			action: "webhook.disabled",
			departmentId: job.endpoint.departmentId,
			target: { type: "webhook_endpoint", id: job.endpoint.id },
			detail: { reason, by: "system" },
		},
	);
}

async function recordFailure(
	{ db, random }: DeliverDeps,
	job: Job,
	attempt: number,
	failure: Failure,
	now: Date,
) {
	const isGone = failure.status === GONE;
	const next = isGone ? null : nextAttemptAt(attempt, failure.retryAfterMs, now, random);

	await db.transaction(async (tx) => {
		const [endpoint] = await tx
			.update(webhookEndpoints)
			.set({
				failingSince: sql`coalesce(${webhookEndpoints.failingSince}, ${now.toISOString()})`,
			})
			.where(eq(webhookEndpoints.id, job.endpoint.id))
			.returning({ failingSince: webhookEndpoints.failingSince });

		// Deleted in the meantime, and its deliveries with it.
		if (!endpoint?.failingSince) return;

		if (isGone) {
			await disableEndpoint(tx, job, "The receiver answered 410 Gone.", now);
		} else if (now.getTime() - endpoint.failingSince.getTime() >= DISABLE_AFTER_MS) {
			await disableEndpoint(tx, job, "Every delivery failed for three days.", now);
		}

		await tx
			.update(deliveries)
			.set({
				lastStatusCode: failure.status,
				lastError: failure.error,
				...(next
					? { status: "waiting" as const, nextAttemptAt: next }
					: { status: "failed" as const, finishedAt: now }),
			})
			.where(heldBy(job.delivery.id, attempt));
	});
}

const fail = (db: Database, deliveryId: string, error: string, now: Date) =>
	db
		.update(deliveries)
		.set({ status: "failed", lastError: error, finishedAt: now })
		.where(and(eq(deliveries.id, deliveryId), eq(deliveries.status, "queued")));

/** The attempt does not count, because the receiver was never asked. */
async function postpone(db: Database, deliveryId: string, attempt: number, now: Date) {
	await db
		.update(deliveries)
		.set({
			status: "waiting",
			attempts: attempt - 1,
			nextAttemptAt: new Date(now.getTime() + PROXY_PAUSE_MS),
			lastError: "PaperWasp cannot send anything at the moment. It tries again.",
		})
		.where(heldBy(deliveryId, attempt));
}

/** Sends the request once. Returns the status of a 2xx answer, or what went wrong. */
async function attemptOnce(
	{ send, webUrl }: DeliverDeps,
	log: Logger,
	job: Job,
	now: () => Date,
): Promise<number | Failure> {
	let request: OutgoingRequest;

	try {
		request = buildRequest(job, webUrl, now());
	} catch (err) {
		log.error({ event: "delivery.not_built", err }, "request could not be built");

		return { status: null, error: "The request could not be prepared.", retryAfterMs: 0 };
	}

	try {
		const reply = await send(request);

		return isSuccess(reply.status) ? reply.status : failureOf(reply, request.url, now());
	} catch (error) {
		if (error instanceof ProxyUnavailableError) throw error;

		return { status: null, error: describeError(error), retryAfterMs: 0 };
	}
}

/** Makes one attempt and records the result. Calling it again after success sends nothing. */
export async function deliver(deps: DeliverDeps, deliveryId: string): Promise<void> {
	const { db, now = () => new Date() } = deps;
	const job = await load(db, deliveryId);

	if (job?.delivery.status !== "queued") return;

	if (job.endpoint.disabledAt) {
		await fail(db, deliveryId, "The endpoint is disabled.", now());
		return;
	}

	const attempt = await claim(db, deliveryId, now());

	if (attempt === null) return;

	if (attempt > ATTEMPTS_MAX) {
		// Only when Notifiers kept dying before they could record a result.
		await fail(db, deliveryId, "No attempt could be completed.", now());
		return;
	}

	const log = deps.log.child({ deliveryId, endpointId: job.endpoint.id, attempt });
	const startedAt = performance.now();

	try {
		const result = await attemptOnce(deps, log, job, now);
		const status = typeof result === "number" ? result : result.status;
		const durationMs = Math.round(performance.now() - startedAt);

		if (typeof result === "number") {
			log.info({ event: "delivery.delivered", status, durationMs }, "delivered");
			await recordSuccess(db, job, attempt, result, now());
			count("paperwasp_deliveries_total", { outcome: "delivered" });
		} else {
			log.info({ event: "delivery.failed", status, durationMs }, "delivery failed");
			await recordFailure(deps, job, attempt, result, now());
			count("paperwasp_deliveries_total", { outcome: "failed" });
		}
	} catch (error) {
		if (!(error instanceof ProxyUnavailableError)) throw error;

		log.error({ event: "proxy.unavailable" }, "egress proxy cannot be reached");
		await postpone(db, deliveryId, attempt, now());
		count("paperwasp_deliveries_total", { outcome: "no_proxy" });
	}
}
