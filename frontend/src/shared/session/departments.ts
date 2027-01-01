import type { Permission } from "@paperwasp/backend/permissions";
import { useQuery } from "@tanstack/react-query";
import { trpc } from "../api/client";
import type { Me } from "./session";

/** Hides what the server would refuse. The server alone decides. */
export const mayHere = (me: Me, permission: Permission, departmentId: string): boolean =>
	(
		me.departments.find(({ id }) => id === departmentId)?.permissions as
			| readonly Permission[]
			| undefined
	)?.includes(permission) ?? false;

export const may = (me: Me, permission: Permission): boolean =>
	(me.permissions as readonly Permission[]).includes(permission);

export function useDepartmentNames() {
	const list = useQuery({ ...trpc.departments.list.queryOptions(), staleTime: 60_000 });

	return {
		list: list.data ?? [],
		nameOf: (id: string | null | undefined) => list.data?.find((one) => one.id === id)?.name,
	};
}
