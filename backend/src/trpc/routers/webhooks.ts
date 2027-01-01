import { DepartmentInput } from "../../models/people";
import {
	CreateEndpointInput,
	DeliveryFilter,
	DeliveryInput,
	EndpointChanges,
	EndpointInput,
} from "../../models/webhook";
import * as webhooks from "../../services/webhook.service";
import { protectedProcedure, router } from "../trpc";

const OK = { ok: true as const };

/** All need "department.webhooks" in the endpoint's department, which the service checks. */
export const webhooksRouter = router({
	// trpc.webhooks.list.query({ departmentId })
	list: protectedProcedure
		.input(DepartmentInput)
		.query(({ ctx, input }) => webhooks.listEndpoints(ctx, input)),

	// trpc.webhooks.create.mutate({ departmentId, kind, name, url, events }) - returns the secret once
	create: protectedProcedure
		.input(CreateEndpointInput)
		.mutation(({ ctx, input }) => webhooks.createEndpoint(ctx, input)),

	// trpc.webhooks.update.mutate({ id, name?, url?, events?, includeFileNames? })
	update: protectedProcedure
		.input(EndpointChanges)
		.input(EndpointInput)
		.mutation(({ ctx, input }) => webhooks.updateEndpoint(ctx, input)),

	// trpc.webhooks.rotateSecret.mutate({ id }) - returns the new secret once
	rotateSecret: protectedProcedure
		.input(EndpointInput)
		.mutation(({ ctx, input }) => webhooks.rotateSecret(ctx, input)),

	// trpc.webhooks.enable.mutate({ id })
	enable: protectedProcedure.input(EndpointInput).mutation(async ({ ctx, input }) => {
		await webhooks.enableEndpoint(ctx, input);

		return OK;
	}),

	// trpc.webhooks.disable.mutate({ id })
	disable: protectedProcedure.input(EndpointInput).mutation(async ({ ctx, input }) => {
		await webhooks.disableEndpoint(ctx, input);

		return OK;
	}),

	// trpc.webhooks.delete.mutate({ id })
	delete: protectedProcedure.input(EndpointInput).mutation(async ({ ctx, input }) => {
		await webhooks.deleteEndpoint(ctx, input);

		return OK;
	}),

	// trpc.webhooks.sendTest.mutate({ id })
	sendTest: protectedProcedure
		.input(EndpointInput)
		.mutation(({ ctx, input }) => webhooks.sendTest(ctx, input)),

	// trpc.webhooks.deliveries.query({ id, status?, limit?, cursor? })
	deliveries: protectedProcedure
		.input(EndpointInput)
		.input(DeliveryFilter)
		.query(({ ctx, input }) => webhooks.listDeliveries(ctx, input)),

	// trpc.webhooks.redeliver.mutate({ id, deliveryId })
	redeliver: protectedProcedure
		.input(DeliveryInput)
		.mutation(({ ctx, input }) => webhooks.redeliver(ctx, input)),
});
