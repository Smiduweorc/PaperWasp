/** What the lists can be narrowed to, and what may stand in the address for it. */
export const SHOWN = ["active", "completed", "failed", "cancelled", "files"] as const;
export const DELIVERY_STATES = ["waiting", "queued", "delivered", "failed"] as const;
