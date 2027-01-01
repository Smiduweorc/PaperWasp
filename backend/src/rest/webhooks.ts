import { Elysia } from "elysia";
import type { AppDeps } from "../app";
import { DepartmentInput } from "../models/people";
import {
	CreateEndpointInput,
	DeliveryFilter,
	DeliveryInput,
	EndpointChanges,
	EndpointInput,
} from "../models/webhook";
import { webhookDocs } from "../openapi/paths/webhooks";
import * as webhooks from "../services/webhook.service";
import { restContext } from "./context";
import { REST_PREFIX } from "./prefix";

const signedIn = true;
const OK = { ok: true as const };

/** Everything here runs behind restContext: session, then the CSRF check for cookies. */
export function webhookRoutes(deps: AppDeps) {
	return (
		new Elysia({ prefix: `${REST_PREFIX}/webhook-endpoints` })
			.use(restContext(deps))

			// GET /api/v1/webhook-endpoints?departmentId= -> listEndpoints
			.get("", ({ ctx, query }) => webhooks.listEndpoints(ctx, query), {
				detail: webhookDocs.listWebhookEndpoints,
				signedIn,
				query: DepartmentInput,
			})

			// POST /api/v1/webhook-endpoints -> createEndpoint. The secret is shown once.
			.post("", ({ ctx, body }) => webhooks.createEndpoint(ctx, body), {
				detail: webhookDocs.createWebhookEndpoint,
				signedIn,
				body: CreateEndpointInput,
			})

			// PATCH /api/v1/webhook-endpoints/:id -> updateEndpoint
			.patch(
				"/:id",
				({ ctx, params, body }) => webhooks.updateEndpoint(ctx, { ...body, ...params }),
				{
					detail: webhookDocs.updateWebhookEndpoint,
					signedIn,
					params: EndpointInput,
					body: EndpointChanges,
				},
			)

			// DELETE /api/v1/webhook-endpoints/:id -> deleteEndpoint
			.delete(
				"/:id",
				async ({ ctx, params }) => {
					await webhooks.deleteEndpoint(ctx, params);

					return OK;
				},
				{ detail: webhookDocs.deleteWebhookEndpoint, signedIn, params: EndpointInput },
			)

			// POST /api/v1/webhook-endpoints/:id/rotate-secret -> rotateSecret
			.post("/:id/rotate-secret", ({ ctx, params }) => webhooks.rotateSecret(ctx, params), {
				detail: webhookDocs.rotateWebhookSecret,
				signedIn,
				params: EndpointInput,
			})

			// POST /api/v1/webhook-endpoints/:id/enable -> enableEndpoint
			.post(
				"/:id/enable",
				async ({ ctx, params }) => {
					await webhooks.enableEndpoint(ctx, params);

					return OK;
				},
				{ detail: webhookDocs.enableWebhookEndpoint, signedIn, params: EndpointInput },
			)

			// POST /api/v1/webhook-endpoints/:id/disable -> disableEndpoint
			.post(
				"/:id/disable",
				async ({ ctx, params }) => {
					await webhooks.disableEndpoint(ctx, params);

					return OK;
				},
				{ detail: webhookDocs.disableWebhookEndpoint, signedIn, params: EndpointInput },
			)

			// POST /api/v1/webhook-endpoints/:id/test -> sendTest -> queue "notify"
			.post("/:id/test", ({ ctx, params }) => webhooks.sendTest(ctx, params), {
				detail: webhookDocs.testWebhookEndpoint,
				signedIn,
				params: EndpointInput,
			})

			// GET /api/v1/webhook-endpoints/:id/deliveries -> listDeliveries
			.get(
				"/:id/deliveries",
				({ ctx, params, query }) => webhooks.listDeliveries(ctx, { ...query, ...params }),
				{
					detail: webhookDocs.listWebhookDeliveries,
					signedIn,
					params: EndpointInput,
					query: DeliveryFilter,
				},
			)

			// POST /api/v1/webhook-endpoints/:id/deliveries/:deliveryId/redeliver -> redeliver
			.post(
				"/:id/deliveries/:deliveryId/redeliver",
				({ ctx, params }) => webhooks.redeliver(ctx, params),
				{ detail: webhookDocs.redeliverWebhook, signedIn, params: DeliveryInput },
			)
	);
}
