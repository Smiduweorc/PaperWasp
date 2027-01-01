import { Elysia } from "elysia";
import { requestIdFrom } from "../lib/logger";
import { ADDRESS_HEADER, clientAddress } from "./address";

/**
 * A request id and a start time for each call. The id is returned, so a client can quote it.
 *
 * Set in onRequest, because a derive does not run for an unmatched route or a body that does not
 * parse. Named, so that Elysia runs it once: twice would log one random id and answer with another.
 */
export const requestContext = new Elysia({ name: "request-context" })
	.decorate({ requestId: "", startedAt: 0 })
	.onRequest((context) => {
		context.requestId = requestIdFrom(context.request.headers.get("x-request-id"));
		context.startedAt = performance.now();
		// A header, because the tRPC mount gets a rebuilt Request and headers are all it keeps.
		const { headers } = context.request;
		const socket = context.server?.requestIP(context.request)?.address;
		headers.set(ADDRESS_HEADER, clientAddress(headers.get("x-forwarded-for"), socket) ?? "");
		context.set.headers["x-request-id"] = context.requestId;
	});
