import type { inferOutput } from "@trpc/tanstack-react-query";
import type { trpc } from "../../shared/api/client";
import { rangeOf } from "../../shared/usage/period";
import type { AuditSearch } from "../router";

export type AuditEvent = inferOutput<typeof trpc.audit.list>[number];

/** The filters in the address, as the server wants them. Days are days here, not in UTC. */
export function auditFilter({ action, result, actor, target, department, from, to }: AuditSearch) {
	const start = from && rangeOf({ period: "own", from, to: from })?.from;
	const end = to && rangeOf({ period: "own", from: to, to })?.to;

	return {
		...(action && { action }),
		...(result && { result }),
		...(actor && { actorId: actor }),
		...(target && { targetId: target }),
		...(department && { departmentId: department }),
		...(start && { from: start }),
		...(end && { to: end }),
	};
}

/** Every look at the trail is recorded, so it is not asked for again without a reason. */
export const LOOK_ONCE = { staleTime: 5 * 60_000, refetchOnWindowFocus: false } as const;
