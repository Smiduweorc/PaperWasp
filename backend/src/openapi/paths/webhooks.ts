import { DepartmentInput } from "../../models/people";
import {
	CreateEndpointInput,
	DeliveryFilter,
	DeliveryInput,
	EndpointChanges,
	EndpointInput,
} from "../../models/webhook";
import { REST_PREFIX } from "../../rest/prefix";
import { type ApiRoute, describeRoutes } from "../registry";
import {
	DeliveryView,
	DoneView,
	NewEndpointView,
	NewSecretView,
	QueuedDeliveryView,
	WebhookEndpointView,
} from "../schemas";

const PATH = `${REST_PREFIX}/webhook-endpoints`;
const shared = { tags: ["Webhooks"], access: "signedIn" } as const;
const errors = {
	400: "The input is not valid.",
	401: "Signed out, or the session was ended.",
	403: "You lack department.webhooks in this department, or the CSRF token is missing.",
	503: "The database cannot be reached, so the token cannot be checked.",
};
const endpointErrors = { ...errors, 404: "There is no such endpoint." };
const done = { description: "Done, or it already was.", schema: DoneView };

const routes: ApiRoute[] = [
	{
		...shared,
		method: "get",
		path: PATH,
		operationId: "listWebhookEndpoints",
		summary: "A department's endpoints, oldest first. At most 20 exist.",
		procedure: "webhooks.list",
		request: { query: DepartmentInput },
		responses: {
			...errors,
			200: { description: "The endpoints.", schema: WebhookEndpointView.array() },
		},
	},
	{
		...shared,
		method: "post",
		path: PATH,
		operationId: "createWebhookEndpoint",
		summary: "Adds a signed webhook or a Discord channel.",
		description:
			"Webhooks follow https://www.standardwebhooks.com and are signed with the secret in this answer, which is not shown again. Receivers can get an event twice or out of order: deduplicate on webhook-id.",
		procedure: "webhooks.create",
		request: { body: CreateEndpointInput },
		responses: {
			...errors,
			200: { description: "The endpoint and its secret.", schema: NewEndpointView },
			404: "There is no such department.",
			409: "The department has 20 endpoints already.",
		},
	},
	{
		...shared,
		method: "patch",
		path: `${PATH}/:id`,
		operationId: "updateWebhookEndpoint",
		summary: "Changes the fields that are given.",
		procedure: "webhooks.update",
		request: { params: EndpointInput, body: EndpointChanges },
		responses: {
			...endpointErrors,
			200: { description: "The endpoint after the change.", schema: WebhookEndpointView },
		},
	},
	{
		...shared,
		method: "delete",
		path: `${PATH}/:id`,
		operationId: "deleteWebhookEndpoint",
		summary: "Deletes the endpoint and its deliveries.",
		procedure: "webhooks.delete",
		request: { params: EndpointInput },
		responses: { ...endpointErrors, 200: { description: "Deleted.", schema: DoneView } },
	},
	{
		...shared,
		method: "post",
		path: `${PATH}/:id/rotate-secret`,
		operationId: "rotateWebhookSecret",
		summary: "Replaces the signing secret. The old one stops working at once.",
		procedure: "webhooks.rotateSecret",
		request: { params: EndpointInput },
		responses: {
			...endpointErrors,
			200: { description: "The new secret, shown once.", schema: NewSecretView },
		},
	},
	{
		...shared,
		method: "post",
		path: `${PATH}/:id/enable`,
		operationId: "enableWebhookEndpoint",
		summary: "Switches the endpoint on again.",
		procedure: "webhooks.enable",
		request: { params: EndpointInput },
		responses: { ...endpointErrors, 200: done },
	},
	{
		...shared,
		method: "post",
		path: `${PATH}/:id/disable`,
		operationId: "disableWebhookEndpoint",
		summary: "Switches the endpoint off. Deliveries still waiting will fail.",
		procedure: "webhooks.disable",
		request: { params: EndpointInput },
		responses: { ...endpointErrors, 200: done },
	},
	{
		...shared,
		method: "post",
		path: `${PATH}/:id/test`,
		operationId: "testWebhookEndpoint",
		summary: "Sends a webhook.test event. The result appears in the deliveries.",
		procedure: "webhooks.sendTest",
		request: { params: EndpointInput },
		responses: {
			...endpointErrors,
			200: { description: "The delivery to look up.", schema: QueuedDeliveryView },
			409: "The endpoint is disabled, or a test is already on its way.",
		},
	},
	{
		...shared,
		method: "get",
		path: `${PATH}/:id/deliveries`,
		operationId: "listWebhookDeliveries",
		summary: "What was sent and how it went, newest first.",
		description: "For the next page, pass the id of the last delivery you have as cursor.",
		procedure: "webhooks.deliveries",
		request: { params: EndpointInput, query: DeliveryFilter },
		responses: {
			...endpointErrors,
			200: { description: "One page, 50 unless limited.", schema: DeliveryView.array() },
		},
	},
	{
		...shared,
		method: "post",
		path: `${PATH}/:id/deliveries/:deliveryId/redeliver`,
		operationId: "redeliverWebhook",
		summary: "Sends the same event again, with the same webhook-id.",
		procedure: "webhooks.redeliver",
		request: { params: DeliveryInput },
		responses: {
			...endpointErrors,
			200: { description: "The new delivery.", schema: QueuedDeliveryView },
			409: "The endpoint is disabled, or this event is already on its way.",
		},
	},
];

describeRoutes(routes);
