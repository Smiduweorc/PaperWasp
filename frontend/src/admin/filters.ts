/** What the lists can be narrowed to, and what may stand in the address for it. */
export const TASK_STATES = [
	"waiting",
	"queued",
	"running",
	"completed",
	"failed",
	"cancelled",
] as const;
export const APPROVAL_STATES = ["pending", "approved", "refused", "withdrawn", "expired"] as const;
export const AUDIT_RESULTS = ["allowed", "refused"] as const;
export const PERSON_TABS = ["roles", "departments", "keys", "usage"] as const;
export const ROLE_TABS = ["permissions", "members"] as const;
export const DEPARTMENT_TABS = ["members", "permissions", "limits", "usage"] as const;
