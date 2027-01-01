import { type } from "arktype";
import { Reason } from "./people";

export const ListApprovalsInput = type({
	/** Your own requests. Without it, everybody's, which needs the right to decide. */
	"mine?": "boolean",
	"status?": "'pending' | 'approved' | 'refused' | 'withdrawn' | 'expired'",
	"limit?": "1 <= number.integer <= 100",
	/** The id of the last request you have. */
	"cursor?": "string.uuid",
});
export const ApprovalInput = type({ approvalId: "string.uuid" });
export const ApproveInput = type({ approvalId: "string.uuid", "reason?": Reason });
export const RefuseInput = type({ approvalId: "string.uuid", reason: Reason });
