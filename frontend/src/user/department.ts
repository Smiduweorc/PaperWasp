import type { DepartmentPermission } from "@paperwasp/backend/permissions";
import { useSearch } from "@tanstack/react-router";
import { may, mayHere } from "../shared/session/departments";
import { type Me, useMe } from "../shared/session/session";

const KEY = "paperwasp.department";

/** The department in the address, or the last one used here, or the first one. */
export function chooseDepartment(me: Me, asked: string | undefined): string | undefined {
	const ids = me.departments.map(({ id }) => id);

	return [asked, localStorage.getItem(KEY)].find((id) => id && ids.includes(id)) ?? ids[0];
}

export const rememberDepartment = (id: string): void => localStorage.setItem(KEY, id);

export function useDepartment(): string | undefined {
	const me = useMe();
	const { department } = useSearch({ strict: false }) as { department?: string };

	return chooseDepartment(me, department);
}

const TABS = [
	{ to: "/department/members", name: "Members", needs: "department.members" },
	{ to: "/department/permissions", name: "Permissions", needs: "department.overrides" },
	{ to: "/department/api-keys", name: "API keys", needs: "department.service_accounts" },
	{ to: "/department/webhooks", name: "Webhooks", needs: "department.webhooks" },
	{ to: "/department/limits", name: "Limits", needs: "department.retention" },
	{ to: "/department/usage", name: "Usage", needs: "files.view_department" },
] as const satisfies { to: string; name: string; needs: DepartmentPermission }[];

/** What this person can do something with. Without any, the place is not shown. */
export const departmentTabs = (me: Me, departmentId: string | undefined) =>
	TABS.filter(
		({ needs }) =>
			departmentId &&
			(mayHere(me, needs, departmentId) ||
				(needs === "department.retention" && may(me, "quotas.manage"))),
	);
