import { randomBytes, randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import { authorize } from "../auth/authorize";
import type { Transaction } from "../auth/revocation";
import { deliveries, departments, events, webhookEndpoints } from "../db/schema";
import { AppError, parseInput } from "../lib/errors";
import { encrypt } from "../lib/secrets";
import { DepartmentInput } from "../models/people";
import {
	CreateEndpointInput,
	DeliveryInput,
	EndpointInput,
	ListDeliveriesInput,
	UpdateEndpointInput,
} from "../models/webhook";
import { parseEndpointUrl } from "../notifications/address";
import { type AuditEntry, writeAudit } from "./audit.service";
import type { ServiceCtx } from "./context";

/** Every event is sent to each of them, so the number is limited. */
const ENDPOINTS_MAX = 20;
const TEST_EVENT = "webhook.test";

type Endpoint = typeof webhookEndpoints.$inferSelect;

/** Everything a person may see. The address and the secret are never shown again. */
const VISIBLE = {
	id: webhookEndpoints.id,
	departmentId: webhookEndpoints.departmentId,
	kind: webhookEndpoints.kind,
	name: webhookEndpoints.name,
	host: webhookEndpoints.host,
	events: webhookEndpoints.events,
	includeFileNames: webhookEndpoints.includeFileNames,
	disabledAt: webhookEndpoints.disabledAt,
	disabledReason: webhookEndpoints.disabledReason,
	failingSince: webhookEndpoints.failingSince,
	createdAt: webhookEndpoints.createdAt,
};

/** The form Standard Webhooks gives a signing secret. */
const newSecret = () => `whsec_${randomBytes(32).toString("base64")}`;

const notFound = () => new AppError("NOT_FOUND", "There is no such endpoint.");

/** Finds the endpoint's department and checks the caller's permission there. */
async function authorizeEndpoint(ctx: ServiceCtx, id: string): Promise<void> {
	const [found] = await ctx.db
		.select({ departmentId: webhookEndpoints.departmentId })
		.from(webhookEndpoints)
		.where(eq(webhookEndpoints.id, id));

	if (!found) throw notFound();

	await authorize(ctx, "department.webhooks", found.departmentId);
}

/** Runs a change on a locked endpoint. An endpoint never moves to another department. */
async function changeEndpoint<T>(
	ctx: ServiceCtx,
	id: string,
	change: (tx: Transaction, endpoint: Endpoint) => Promise<T>,
): Promise<T> {
	await authorizeEndpoint(ctx, id);

	return ctx.db.transaction(async (tx) => {
		const [endpoint] = await tx
			.select()
			.from(webhookEndpoints)
			.where(eq(webhookEndpoints.id, id))
			.for("update");

		if (!endpoint) throw notFound();

		return change(tx, endpoint);
	});
}

const audit = (
	tx: Transaction,
	ctx: ServiceCtx,
	{ id, departmentId }: Pick<Endpoint, "id" | "departmentId">,
	action: string,
	detail?: AuditEntry["detail"],
) =>
	writeAudit(tx, ctx, {
		action,
		departmentId,
		target: { type: "webhook_endpoint", id },
		...(detail && { detail }),
	});

export async function listEndpoints(ctx: ServiceCtx, input: unknown) {
	const { departmentId } = parseInput(DepartmentInput, input);

	await authorize(ctx, "department.webhooks", departmentId);

	return ctx.db
		.select({
			...VISIBLE,
			// A delivery that failed once and waits for its next try counts as failed.
			lastResult: sql<"delivered" | "failed" | null>`(
				select case when d.status = 'delivered' then 'delivered' else 'failed' end
				from deliveries d
				where d.endpoint_id = webhook_endpoints.id
					and (d.status in ('delivered', 'failed') or d.last_error is not null)
				order by d.created_at desc, d.id desc limit 1
			)`,
		})
		.from(webhookEndpoints)
		.where(eq(webhookEndpoints.departmentId, departmentId))
		.orderBy(asc(webhookEndpoints.createdAt), asc(webhookEndpoints.id))
		.limit(ENDPOINTS_MAX);
}

/** The secret is in the answer once. Discord has none. */
export async function createEndpoint(ctx: ServiceCtx, input: unknown) {
	const { departmentId, kind, name, url, ...rest } = parseInput(CreateEndpointInput, input);

	await authorize(ctx, "department.webhooks", departmentId);

	const { href, host } = parseEndpointUrl(kind, url);
	const id = randomUUID();
	const secret = kind === "webhook" ? newSecret() : null;
	const wanted = [...new Set(rest.events)];

	return ctx.db.transaction(async (tx) => {
		// Locked, so that two calls at once cannot both take the last place.
		const [department] = await tx
			.select({ id: departments.id })
			.from(departments)
			.where(eq(departments.id, departmentId))
			.for("no key update");

		if (!department) throw new AppError("NOT_FOUND", "There is no such department.");

		const [existing] = await tx
			.select({ count: count() })
			.from(webhookEndpoints)
			.where(eq(webhookEndpoints.departmentId, departmentId));

		if ((existing?.count ?? 0) >= ENDPOINTS_MAX) {
			throw new AppError("CONFLICT", `A department can have ${ENDPOINTS_MAX} endpoints.`);
		}

		const [endpoint] = await tx
			.insert(webhookEndpoints)
			.values({
				id,
				departmentId,
				kind,
				name,
				host,
				encryptedUrl: encrypt(href, id),
				encryptedSecret: secret && encrypt(secret, id),
				events: wanted,
				includeFileNames: rest.includeFileNames ?? false,
			})
			.returning(VISIBLE);

		if (!endpoint) throw new AppError("INTERNAL", "Insert returned no row");

		await audit(tx, ctx, endpoint, "webhook.created", {
			kind,
			name,
			host,
			events: wanted,
			includeFileNames: endpoint.includeFileNames,
		});

		return { ...endpoint, secret };
	});
}

export async function updateEndpoint(ctx: ServiceCtx, input: unknown) {
	const { id, url: typed, ...rest } = parseInput(UpdateEndpointInput, input);

	return changeEndpoint(ctx, id, async (tx, before) => {
		const url = typed === undefined ? undefined : parseEndpointUrl(before.kind, typed);
		const after = {
			name: rest.name ?? before.name,
			events: rest.events ? [...new Set(rest.events)] : before.events,
			includeFileNames: rest.includeFileNames ?? before.includeFileNames,
			host: url?.host ?? before.host,
		};
		const [endpoint] = await tx
			.update(webhookEndpoints)
			.set({
				...after,
				...(url && { encryptedUrl: encrypt(url.href, id), failingSince: null }),
			})
			.where(eq(webhookEndpoints.id, id))
			.returning(VISIBLE);

		if (!endpoint) throw notFound();

		await audit(tx, ctx, before, "webhook.changed", {
			from: {
				name: before.name,
				events: before.events,
				includeFileNames: before.includeFileNames,
				host: before.host,
			},
			to: after,
			addressReplaced: url !== undefined,
		});

		return endpoint;
	});
}

/** The old secret stops working at once, also for deliveries that are still to be sent. */
export async function rotateSecret(ctx: ServiceCtx, input: unknown): Promise<{ secret: string }> {
	const { id } = parseInput(EndpointInput, input);

	return changeEndpoint(ctx, id, async (tx, endpoint) => {
		if (endpoint.kind !== "webhook") {
			throw new AppError("BAD_REQUEST", "Discord endpoints have no secret.");
		}

		const secret = newSecret();
		await tx
			.update(webhookEndpoints)
			.set({ encryptedSecret: encrypt(secret, id) })
			.where(eq(webhookEndpoints.id, id));
		await audit(tx, ctx, endpoint, "webhook.secret_rotated");

		return { secret };
	});
}

/** Its deliveries go with it. */
export async function deleteEndpoint(ctx: ServiceCtx, input: unknown): Promise<void> {
	const { id } = parseInput(EndpointInput, input);

	await changeEndpoint(ctx, id, async (tx, endpoint) => {
		await tx.delete(webhookEndpoints).where(eq(webhookEndpoints.id, id));
		await audit(tx, ctx, endpoint, "webhook.deleted", {
			name: endpoint.name,
			host: endpoint.host,
		});
	});
}

/** Also clears what the system noted about failures. Doing it twice changes nothing. */
export async function enableEndpoint(ctx: ServiceCtx, input: unknown): Promise<void> {
	const { id } = parseInput(EndpointInput, input);

	await changeEndpoint(ctx, id, async (tx, endpoint) => {
		if (!endpoint.disabledAt) return;

		await tx
			.update(webhookEndpoints)
			.set({ disabledAt: null, disabledReason: null, failingSince: null })
			.where(eq(webhookEndpoints.id, id));
		await audit(tx, ctx, endpoint, "webhook.enabled");
	});
}

/** Deliveries that are still waiting will fail. Doing it twice changes nothing. */
export async function disableEndpoint(ctx: ServiceCtx, input: unknown): Promise<void> {
	const { id } = parseInput(EndpointInput, input);

	await changeEndpoint(ctx, id, async (tx, endpoint) => {
		if (endpoint.disabledAt) return;

		await tx
			.update(webhookEndpoints)
			.set({ disabledAt: new Date(), disabledReason: "Switched off by a person." })
			.where(eq(webhookEndpoints.id, id));
		await audit(tx, ctx, endpoint, "webhook.disabled", { by: "person" });
	});
}

async function queueDelivery(
	tx: Transaction,
	endpoint: Endpoint,
	eventId: string,
): Promise<{ deliveryId: string }> {
	if (endpoint.disabledAt) {
		throw new AppError("CONFLICT", "The endpoint is disabled. Enable it first.");
	}

	const [delivery] = await tx
		.insert(deliveries)
		.values({ eventId, endpointId: endpoint.id, departmentId: endpoint.departmentId })
		.returning({ deliveryId: deliveries.id });

	if (!delivery) throw new AppError("INTERNAL", "Insert returned no row");

	return delivery;
}

const isUnfinished = inArray(deliveries.status, ["waiting", "queued"]);

/** Goes the same way as a real event. The result shows up in the list of deliveries. */
export async function sendTest(ctx: ServiceCtx, input: unknown): Promise<{ deliveryId: string }> {
	const { id } = parseInput(EndpointInput, input);

	return changeEndpoint(ctx, id, async (tx, endpoint) => {
		const [pending] = await tx
			.select({ id: deliveries.id })
			.from(deliveries)
			.innerJoin(events, eq(events.id, deliveries.eventId))
			.where(and(eq(deliveries.endpointId, id), isUnfinished, eq(events.type, TEST_EVENT)))
			.limit(1);

		if (pending) throw new AppError("CONFLICT", "A test is already on its way.");

		const [event] = await tx
			.insert(events)
			.values({ departmentId: endpoint.departmentId, type: TEST_EVENT, data: {} })
			.returning({ id: events.id });

		if (!event) throw new AppError("INTERNAL", "Insert returned no row");

		const delivery = await queueDelivery(tx, endpoint, event.id);
		await audit(tx, ctx, endpoint, "webhook.test_sent", delivery);

		return delivery;
	});
}

/** Newest first. */
export async function listDeliveries(ctx: ServiceCtx, input: unknown) {
	const { id, status, limit = 50, cursor } = parseInput(ListDeliveriesInput, input);

	await authorizeEndpoint(ctx, id);

	const [last] = cursor
		? await ctx.db
				.select({ id: deliveries.id })
				.from(deliveries)
				.where(and(eq(deliveries.id, cursor), eq(deliveries.endpointId, id)))
		: [];

	if (cursor && !last) throw new AppError("BAD_REQUEST", "Unknown cursor.");

	return ctx.db
		.select({
			id: deliveries.id,
			eventId: deliveries.eventId,
			eventType: events.type,
			jobId: events.jobId,
			status: deliveries.status,
			attempts: deliveries.attempts,
			nextAttemptAt: deliveries.nextAttemptAt,
			lastStatusCode: deliveries.lastStatusCode,
			lastError: deliveries.lastError,
			createdAt: deliveries.createdAt,
			finishedAt: deliveries.finishedAt,
		})
		.from(deliveries)
		.innerJoin(events, eq(events.id, deliveries.eventId))
		.where(
			and(
				eq(deliveries.endpointId, id),
				status ? eq(deliveries.status, status) : undefined,
				// In SQL, because a JavaScript Date drops the microseconds.
				last
					? sql`(${deliveries.createdAt}, ${deliveries.id}) < (select c.created_at, c.id from deliveries c where c.id = ${last.id})`
					: undefined,
			),
		)
		.orderBy(desc(deliveries.createdAt), desc(deliveries.id))
		.limit(limit);
}

/** Sends the same event again, with the same webhook-id, as a new delivery. */
export async function redeliver(ctx: ServiceCtx, input: unknown): Promise<{ deliveryId: string }> {
	const { id, deliveryId } = parseInput(DeliveryInput, input);

	return changeEndpoint(ctx, id, async (tx, endpoint) => {
		const [old] = await tx
			.select({ eventId: deliveries.eventId })
			.from(deliveries)
			.where(and(eq(deliveries.id, deliveryId), eq(deliveries.endpointId, id)));

		if (!old) throw new AppError("NOT_FOUND", "There is no such delivery.");

		const [pending] = await tx
			.select({ id: deliveries.id })
			.from(deliveries)
			.where(
				and(
					eq(deliveries.eventId, old.eventId),
					eq(deliveries.endpointId, id),
					isUnfinished,
				),
			)
			.limit(1);

		if (pending) throw new AppError("CONFLICT", "This event is already on its way.");

		const delivery = await queueDelivery(tx, endpoint, old.eventId);
		await audit(tx, ctx, endpoint, "webhook.redelivered", { from: deliveryId, ...delivery });

		return delivery;
	});
}
