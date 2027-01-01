import { PROTECTED_PERMISSIONS } from "@paperwasp/backend/permissions";
import { useQuery } from "@tanstack/react-query";
import { trpc } from "../shared/api/client";
import { may } from "../shared/session/departments";
import { useMe } from "../shared/session/session";
import type { RoleRow } from "./people/rank";

export type SecondPerson = "always" | "maybe" | "never";

export const isProtected = ({ permissions }: Pick<RoleRow, "permissions">): boolean =>
	permissions.some((permission) => PROTECTED_PERMISSIONS.has(permission));

/**
 * Whether a change to protected permissions has to be approved by somebody else. The server
 * asks for it when the setting is on and two people can approve, see approvals/engine.ts.
 */
export function useSecondPerson(roles: readonly RoleRow[]): SecondPerson {
	const me = useMe();
	const settings = useQuery({
		...trpc.settings.get.queryOptions({}),
		enabled: may(me, "settings.manage") || may(me, "quotas.manage"),
	});
	const setting = settings.data?.effective.twoPersonApproval;
	const approvers = roles
		.filter(({ permissions }) =>
			permissions.some((one) => one === "administrator" || one === "approvals.decide"),
		)
		.map(({ memberCount }) => memberCount);

	if (setting === "off" || approvers.reduce((sum, count) => sum + count, 0) < 2) return "never";

	// One person can have two such roles, so only two people in the same role are certain.
	return setting !== undefined && approvers.some((count) => count >= 2) ? "always" : "maybe";
}

export const APPROVAL_NOTES: Record<SecondPerson, string> = {
	always: "A second person has to approve any change to it.",
	maybe: "A second person may have to approve a change to it.",
	never: "",
};
