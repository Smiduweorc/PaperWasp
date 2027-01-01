import { type } from "arktype";

const Moment = type(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/)
	.narrow((text) => !Number.isNaN(Date.parse(text)))
	.describe('a moment in UTC like "2026-12-31T10:15:02Z"');

const AuditFilter = type({
	"departmentId?": "string.uuid",
	"actorId?": "string.uuid",
	"targetId?": "string <= 100",
	"action?": "string <= 100",
	"result?": "'allowed' | 'refused'",
});
export type AuditFilter = typeof AuditFilter.infer;

export const ListAuditInput = AuditFilter.and({
	"from?": Moment,
	/** Not included. */
	"to?": Moment,
	/** Leaves out that somebody looked at the trail or checked it. */
	"withoutLooks?": "boolean",
	"limit?": "1 <= number.integer <= 100",
	/** The id of the last event you have. */
	"cursor?": "string.uuid",
});
export const ExportAuditInput = AuditFilter.and({ from: Moment, to: Moment });
export const VerifyAuditInput = type({
	from: "1 <= number.integer <= 1000000000000",
	to: "1 <= number.integer <= 1000000000000",
});
