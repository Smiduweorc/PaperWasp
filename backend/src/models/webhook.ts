import { type } from "arktype";
import { EVENT_TYPES } from "../notifications/events";
import { Name } from "./name";

const Id = type("string.uuid");
/** What an address may be depends on the kind, so the service checks the rest. */
const Url = type("1 <= string <= 2000");
const EventList = type
	.enumerated(...EVENT_TYPES)
	.array()
	.atLeastLength(1)
	.atMostLength(20);

export const EndpointInput = type({ id: Id });
export const CreateEndpointInput = type({
	departmentId: Id,
	kind: "'webhook' | 'discord'",
	name: Name,
	url: Url,
	events: EventList,
	"includeFileNames?": "boolean",
});
export const EndpointChanges = type({
	"name?": Name,
	"url?": Url,
	"events?": EventList,
	"includeFileNames?": "boolean",
});
export const UpdateEndpointInput = EndpointChanges.and(EndpointInput);

const PageSize = type("1 <= number.integer <= 100");
export const DeliveryFilter = type({
	"status?": "'waiting' | 'queued' | 'delivered' | 'failed'",
	// In a query string every value is text.
	"limit?": PageSize.or(type("string.integer.parse").to(PageSize)),
	/** The id of the last delivery you have. */
	"cursor?": Id,
});
export const ListDeliveriesInput = DeliveryFilter.and(EndpointInput);
export const DeliveryInput = type({ id: Id, deliveryId: Id });
