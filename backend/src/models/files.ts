import { type } from "arktype";
import { TARGET_FORMATS } from "../conversions/catalogue";

const FileName = type(
	// biome-ignore lint/suspicious/noControlCharactersInRegex: they are what is refused.
	/^[^\u0000-\u001f\u007f/\\]{1,255}$/,
).describe("a file name of at most 255 characters without slashes or control characters");
const Id = type("string.uuid");

export const CreateUploadInput = type({
	departmentId: Id,
	name: FileName,
	size: "1 <= number.integer <= 1099511627776",
});
export const UploadParams = type({ id: Id });
export const CompleteUploadInput = type({
	parts: type({ number: "1 <= number.integer <= 10000", etag: "1 <= string <= 200" })
		.array()
		.atLeastLength(1)
		.atMostLength(10_000),
});
export const CompleteUploadCall = CompleteUploadInput.and({ id: Id });

export const ListFilesInput = type({
	departmentId: Id,
	"kind?": "'input' | 'result'",
	/** Somebody else's files need "files.view_department". Left out: your own. */
	"ownerId?": Id,
	"search?": "string <= 100",
	"limit?": "1 <= number.integer <= 100",
	"cursor?": Id,
});
export const OpenOthersInput = type({
	id: Id,
	reason: type("3 <= string <= 500").describe("a reason of 3 to 500 characters"),
});

const Options = type({
	"quality?": "1 <= number.integer <= 100",
	"maxWidth?": "1 <= number.integer <= 16384",
	"maxHeight?": "1 <= number.integer <= 16384",
	"stripMetadata?": "boolean",
	"dpi?": "36 <= number.integer <= 600",
	"videoQuality?": "'small' | 'balanced' | 'high'",
	"audioBitrate?": "32 <= number.integer <= 320",
	"+": "reject",
});
export const CreateJobInput = type({
	departmentId: Id,
	tasks: type({ fileId: Id, to: type.enumerated(...TARGET_FORMATS), "options?": Options })
		.array()
		.atLeastLength(1)
		.atMostLength(1_000),
	"keepHours?": "1 <= number.integer <= 87600",
});
export const CreateJobCall = CreateJobInput.and({ "idempotencyKey?": "1 <= string <= 200" });
export const JobParams = type({ id: Id });
/** The reason is for the person whose job it is. */
export const CancelJobInput = type({ id: Id, "reason?": "3 <= string <= 500" });
export const ListJobsInput = type({
	departmentId: Id,
	"status?": "'active' | 'completed' | 'failed' | 'cancelled'",
	/** Everybody's jobs need "files.view_department". Left out: your own. */
	"everybody?": "boolean",
	"limit?": "1 <= number.integer <= 100",
	"cursor?": Id,
});
export const ListTasksInput = type({
	id: Id,
	"limit?": "1 <= number.integer <= 100",
	"cursor?": Id,
});

/** In a query string every value is text. */
const LimitText = type(/^(?:[1-9][0-9]?|100)$/).describe("a number from 1 to 100");

export const ListJobsQuery = type({
	departmentId: Id,
	"status?": "'active' | 'completed' | 'failed' | 'cancelled'",
	"everybody?": "'true'",
	"limit?": LimitText,
	"cursor?": Id,
});
export const ListTasksQuery = type({ "limit?": LimitText, "cursor?": Id });
