import { describeOperations } from "../registry";
import {
	DeliveryView,
	DoneView,
	NewEndpointView,
	NewSecretView,
	QueuedDeliveryView,
	WebhookEndpointView,
} from "../schemas";

const shared = { tags: ["Webhooks"] };
const errors = {
	400: "The input is not valid.",
	401: "Signed out, or the session was ended.",
	403: "You lack department.webhooks in this department, or the CSRF token is missing.",
	503: "The database cannot be reached, so the token cannot be checked.",
};
const endpointErrors = { ...errors, 404: "There is no such endpoint." };
const done = { description: "Done, or it already was.", schema: DoneView };

export const webhookDocs = describeOperations({
	listWebhookEndpoints: {
		...shared,
		summary: "A department's endpoints, oldest first. At most 20 exist.",
		procedure: "webhooks.list",
		responses: {
			...errors,
			200: { description: "The endpoints.", schema: WebhookEndpointView.array() },
		},
	},
	createWebhookEndpoint: {
		...shared,
		summary: "Adds a signed webhook or a Discord channel.",
		description:
			"Webhooks follow https://www.standardwebhooks.com and are signed with the secret in this answer, which is not shown again. Receivers can get an event twice or out of order: deduplicate on webhook-id.",
		procedure: "webhooks.create",
		responses: {
			...errors,
			200: { description: "The endpoint and its secret.", schema: NewEndpointView },
			404: "There is no such department.",
			409: "The department has 20 endpoints already.",
		},
	},
	updateWebhookEndpoint: {
		...shared,
		summary: "Changes the fields that are given.",
		procedure: "webhooks.update",
		responses: {
			...endpointErrors,
			200: { description: "The endpoint after the change.", schema: WebhookEndpointView },
		},
	},
	deleteWebhookEndpoint: {
		...shared,
		summary: "Deletes the endpoint and its deliveries.",
		procedure: "webhooks.delete",
		responses: { ...endpointErrors, 200: { description: "Deleted.", schema: DoneView } },
	},
	rotateWebhookSecret: {
		...shared,
		summary: "Replaces the signing secret. The old one stops working at once.",
		procedure: "webhooks.rotateSecret",
		responses: {
			...endpointErrors,
			200: { description: "The new secret, shown once.", schema: NewSecretView },
		},
	},
	enableWebhookEndpoint: {
		...shared,
		summary: "Switches the endpoint on again.",
		procedure: "webhooks.enable",
		responses: { ...endpointErrors, 200: done },
	},
	disableWebhookEndpoint: {
		...shared,
		summary: "Switches the endpoint off. Deliveries still waiting will fail.",
		procedure: "webhooks.disable",
		responses: { ...endpointErrors, 200: done },
	},
	testWebhookEndpoint: {
		...shared,
		summary: "Sends a webhook.test event. The result appears in the deliveries.",
		procedure: "webhooks.sendTest",
		responses: {
			...endpointErrors,
			200: { description: "The delivery to look up.", schema: QueuedDeliveryView },
			409: "The endpoint is disabled, or a test is already on its way.",
		},
	},
	listWebhookDeliveries: {
		...shared,
		summary: "What was sent and how it went, newest first.",
		description: "For the next page, pass the id of the last delivery you have as cursor.",
		procedure: "webhooks.deliveries",
		responses: {
			...endpointErrors,
			200: { description: "One page, 50 unless limited.", schema: DeliveryView.array() },
		},
	},
	redeliverWebhook: {
		...shared,
		summary: "Sends the same event again, with the same webhook-id.",
		procedure: "webhooks.redeliver",
		responses: {
			...endpointErrors,
			200: { description: "The new delivery.", schema: QueuedDeliveryView },
			409: "The endpoint is disabled, or this event is already on its way.",
		},
	},
});
