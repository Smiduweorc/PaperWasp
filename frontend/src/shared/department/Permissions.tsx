import type { DepartmentPermission } from "@paperwasp/backend/permissions";
import { useQuery } from "@tanstack/react-query";
import type { inferOutput } from "@trpc/tanstack-react-query";
import { useState } from "react";
import { trpc } from "../api/client";
import { mayHere } from "../session/departments";
import { useMe } from "../session/session";
import { SelectField } from "../ui/Field";
import { useSetSearch } from "../ui/listSearch";
import { Loaded } from "../ui/States";
import { FindPerson, type FoundPerson } from "./FindPerson";
import { inheritedBy, NO_RULE } from "./overrides";
import { PermissionGrid } from "./PermissionGrid";

type Answer = inferOutput<typeof trpc.departments.overrides>;
const SOMEBODY = "somebody";

/** Whom the rules are for: a role, or a person with rules of their own. */
function subjectsOf({ roles, overrides }: Answer, added: FoundPerson | null) {
	const people = overrides.flatMap(({ userId, userName }) =>
		userId ? [{ id: userId, name: userName ?? "Unknown person" }] : [],
	);
	if (added && !people.some(({ id }) => id === added.id)) people.push(added);

	return { everyone: roles.find(({ isEveryone }) => isEveryone), roles, people };
}

interface Props {
	departmentId: string;
	/** The role or person in the address. */
	chosen: string | undefined;
}

const options = (subjects: readonly { id: string; name: string }[]) =>
	subjects.map(({ id, name }) => (
		<option key={id} value={id}>
			{name}
		</option>
	));

function SubjectSelect({
	roles,
	people,
	value,
	mayAdd,
	onChange,
}: {
	roles: readonly { id: string; name: string }[];
	people: readonly { id: string; name: string }[];
	value: string;
	mayAdd: boolean;
	onChange: (id: string) => void;
}) {
	return (
		<SelectField label="For" value={value} onChange={({ target }) => onChange(target.value)}>
			<optgroup label="Roles">{options(roles)}</optgroup>
			<optgroup label="People">
				{options(people)}
				{mayAdd && <option value={SOMEBODY}>Another person...</option>}
			</optgroup>
		</SelectField>
	);
}

export function Permissions({ departmentId, chosen }: Props) {
	const me = useMe();
	const query = useQuery(trpc.departments.overrides.queryOptions({ departmentId }));
	const setSearch = useSetSearch();
	const [added, setAdded] = useState<FoundPerson | null>(null);
	const [isAdding, setAdding] = useState(false);

	return (
		<Loaded query={query} what="the permissions">
			{(data) => {
				const { everyone, roles, people } = subjectsOf(data, added);
				const role = roles.find(({ id }) => id === chosen);
				const person = people.find(({ id }) => id === chosen);
				const subject = person ?? role ?? everyone;
				if (!subject) return null;

				const isPerson = person !== undefined;
				const rule = data.overrides.find((one) =>
					isPerson ? one.userId === subject.id : one.roleId === subject.id,
				);
				const everyoneHere = data.overrides.find((one) => one.roleId === everyone?.id);
				const byRole = (permission: DepartmentPermission) =>
					inheritedBy(permission, subject.id, { role, everyone, everyoneHere });

				return (
					<div className="stack measure">
						<SubjectSelect
							roles={roles}
							people={people}
							value={isAdding ? SOMEBODY : subject.id}
							mayAdd={mayHere(me, "department.members", departmentId)}
							onChange={(id) => {
								setAdding(id === SOMEBODY);
								if (id !== SOMEBODY) void setSearch({ for: id });
							}}
						/>
						{isAdding ? (
							<FindPerson
								departmentId={departmentId}
								onChoose={(found) => {
									setAdded(found);
									setAdding(false);
									void setSearch({ for: found.id });
								}}
							/>
						) : (
							<PermissionGrid
								// A new answer from the server starts the grid afresh.
								key={`${departmentId} ${subject.id} ${JSON.stringify(rule ?? null)}`}
								departmentId={departmentId}
								target={isPerson ? { userId: subject.id } : { roleId: subject.id }}
								name={subject.name}
								isEveryone={subject.id === everyone?.id}
								rule={rule ?? NO_RULE}
								{...(!isPerson && { inherited: byRole })}
							/>
						)}
					</div>
				);
			}}
		</Loaded>
	);
}
