import { Elysia } from "elysia";
import { requestIdFrom } from "../lib/logger";
import { ADDRESS_HEADER, clientAddress } from "./address";

/**
 * A request id per call, echoed back so a client can quote it, and when the call started.
 *
 * Set in onRequest rather than a derive: a derive never runs for an unmatched route or a
 * body that does not parse, and those responses and log lines need the id too. `decorate`
 * is what gives the two fields their types; the values are written per request.
 *
 * Named, so Elysia runs it once however many plugins `.use` it. Twice, and a call with no
 * inbound x-request-id would log under one random id and answer with another.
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
