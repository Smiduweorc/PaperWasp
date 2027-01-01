import { type } from "arktype";
import { FAMILIES } from "../conversions/catalogue";

const Id = type("string.uuid");
const Reason = type("3 <= string <= 500").describe("a reason of 3 to 500 characters");

export const PauseInput = type({ family: type.enumerated(...FAMILIES), reason: Reason });
export const SearchTasksInput = type({
	/** A task, job, file, person or department. */
	"id?": Id,
	"status?": "'waiting' | 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'",
	"family?": type.enumerated(...FAMILIES),
	"limit?": "1 <= number.integer <= 100",
	"cursor?": Id,
});
export const TaskInput = type({ id: Id });
export const RetryInput = type({ id: Id, reason: Reason });
