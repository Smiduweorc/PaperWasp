import { type } from "arktype";

/** The goal: a small conversion begins within 10 seconds. */
export const START_GOAL_MS = 10_000;

const Id = type("string.uuid");
const Moment = type("string.date.iso");
const TimeZone = type("string <= 64")
	.narrow((zone) => {
		try {
			return Boolean(new Intl.DateTimeFormat("en", { timeZone: zone }));
		} catch {
			return false;
		}
	})
	.describe('a time zone name such as "Europe/Berlin"');
const Range = { from: Moment, to: Moment } as const;

export const SummaryInput = type({
	...Range,
	timeZone: TimeZone,
	"departmentId?": Id,
	"callerId?": Id,
});
export const CallersInput = type({
	...Range,
	"departmentId?": Id,
	"sort?": "'tasks' | 'failed' | 'inputBytes' | 'cpuMillis'",
	"offset?": "0 <= number.integer <= 100000",
	"limit?": "1 <= number.integer <= 100",
});
export const UsageRange = type(Range);
export const StorageInput = type({ ...Range, "departmentId?": Id });
