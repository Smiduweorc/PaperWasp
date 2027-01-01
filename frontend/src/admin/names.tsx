import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { trpc } from "../shared/api/client";
import { may, useDepartmentNames } from "../shared/session/departments";
import { useMe } from "../shared/session/session";
import type { Names } from "./oversight/requests";
import { mayOpen } from "./places";

/** One of these is enough to look up names. Asking without one is recorded as a refusal. */
const SEE_NAMES = [
	"people.view",
	"audit.view_all",
	"approvals.decide",
	"operation.view_queues",
] as const;

/** Names for a page of rows, asked for together. */
export function useNames(ids: readonly (string | null | undefined)[]) {
	const wanted = [...new Set(ids.filter((id) => typeof id === "string"))].sort().slice(0, 100);
	const me = useMe();
	const mayAsk = SEE_NAMES.some((permission) => may(me, permission));
	const people = useQuery({
		...trpc.people.names.queryOptions({ ids: wanted }),
		enabled: mayAsk && wanted.length > 0,
		staleTime: 5 * 60_000,
	});
	const byId = new Map(people.data?.map(({ id, name }) => [id, name]));

	return (id: string): string =>
		(id === me.id ? me.name : byId.get(id)) ??
		(!mayAsk
			? "a colleague"
			: people.isPending
				? "..."
				: people.isError
					? "a person"
					: "a deleted account");
}

/** A person's name, leading to their page for whoever may open it. */
export function PersonName({ id, name }: { id: string; name: string }) {
	const me = useMe();

	return may(me, "people.view") ? (
		<Link to="/people/$id" params={{ id }}>
			{name}
		</Link>
	) : (
		name
	);
}

export function DepartmentName({ id }: { id: string }) {
	const me = useMe();
	const { nameOf } = useDepartmentNames();
	const name = nameOf(id) ?? "A department";

	return mayOpen(me, "/departments") && nameOf(id) ? (
		<Link to="/departments/$id" params={{ id }}>
			{name}
		</Link>
	) : (
		name
	);
}

/** People, roles and departments, for sentences about requests and events. */
export function useSentenceNames(people: readonly (string | null | undefined)[]): Names {
	const me = useMe();
	const person = useNames(people);
	const { nameOf } = useDepartmentNames();
	const roles = useQuery({ ...trpc.roles.list.queryOptions(), enabled: may(me, "people.view") });

	const unknownRole = roles.data ? "(deleted)" : roles.isFetching ? "..." : "(name hidden)";

	return {
		person,
		role: (id) => roles.data?.find((one) => one.id === id)?.name ?? unknownRole,
		department: (id) => nameOf(id) ?? "a department",
	};
}
