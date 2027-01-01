import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { inferOutput } from "@trpc/tanstack-react-query";
import type { ReactNode } from "react";
import { trpc } from "../../shared/api/client";
import {
	describeSetting,
	FIELDS,
	type SettingKey,
	type Settings,
} from "../../shared/department/settingFields";
import { formatList } from "../../shared/format";
import { permissionName } from "../../shared/permissions";
import { may, useDepartmentNames } from "../../shared/session/departments";
import { useMe } from "../../shared/session/session";
import type { CellState } from "../../shared/ui/Cell";
import { Fact, Facts } from "../../shared/ui/Facts";
import { DepartmentName, PersonName, useNames } from "../names";
import { peopleInRequest, type RequestInput } from "./requests";

export type Approval = inferOutput<typeof trpc.approvals.byId>;

const inputOf = ({ input }: Approval) => input as RequestInput;

export const APPROVAL_WORDS: Record<Approval["status"], { cell: CellState; name: string }> = {
	pending: { cell: "waiting", name: "Waiting for approval" },
	approved: { cell: "done", name: "Approved" },
	refused: { cell: "failed", name: "Refused" },
	withdrawn: { cell: "stopped", name: "Withdrawn" },
	expired: { cell: "stopped", name: "Expired" },
};

export const peopleOf = (approval: Approval): (string | null | undefined)[] => [
	approval.requestedById,
	approval.decidedById,
	...peopleInRequest(approval.input),
];

const People = ({ ids, nameOf }: { ids: string[]; nameOf: (id: string) => string }) => (
	<ul>
		{ids.map((id) => (
			<li key={id}>
				<PersonName id={id} name={nameOf(id)} />
			</li>
		))}
	</ul>
);

const Permissions = ({ of }: { of: string[] }) => (
	<ul>
		{of.map((permission) => (
			<li key={permission}>{permissionName(permission)}</li>
		))}
	</ul>
);

function useRoleNames(): (id: string) => ReactNode {
	const me = useMe();
	const roles = useQuery({ ...trpc.roles.list.queryOptions(), enabled: may(me, "people.view") });

	return (id) => {
		const role = roles.data?.find((one) => one.id === id);

		return role ? (
			<Link to="/roles/$id" params={{ id }}>
				{role.name}
			</Link>
		) : (
			"A role"
		);
	};
}

function RoleList({ ids }: { ids: string[] }) {
	const roleOf = useRoleNames();
	if (ids.length === 0) return "None";

	return (
		<ul>
			{ids.map((id) => (
				<li key={id}>{roleOf(id)}</li>
			))}
		</ul>
	);
}

/** Whom and what it is about. */
function Subject({ input, nameOf }: { input: RequestInput; nameOf: (id: string) => string }) {
	const roleOf = useRoleNames();
	const { nameOf: departmentOf } = useDepartmentNames();
	const { departmentId, fileId } = input;
	const roleId = input.roleId ?? input.target?.roleId;
	const userId = input.userId ?? input.target?.userId;

	return (
		<>
			{roleId && <Fact name="Role">{roleOf(roleId)}</Fact>}
			{userId && (
				<Fact name="Person">
					<PersonName id={userId} name={nameOf(userId)} />
				</Fact>
			)}
			{departmentId && (
				<Fact name="Department">
					{departmentOf(departmentId) ? (
						<DepartmentName id={departmentId} />
					) : (
						"A department you do not have permission to see"
					)}
				</Fact>
			)}
			{fileId && (
				<Fact name="File">
					<Link to="/conversions" search={{ about: fileId }}>
						The conversion it belongs to
					</Link>
				</Fact>
			)}
		</>
	);
}

/** What would change, in words, so that nobody approves something they cannot read. */
export function ApprovalText({ approval }: { approval: Approval }) {
	const input = inputOf(approval);
	const nameOf = useNames(peopleOf(approval));
	const { name, email, permissions, allow, deny, roleIds, add, remove, set = {}, reset } = input;
	const settings = Object.entries(set) as [SettingKey, Settings[SettingKey]][];
	const settingName = (key: SettingKey) => FIELDS[key]?.name ?? key;

	return (
		<Facts>
			<Subject input={input} nameOf={nameOf} />
			{name && <Fact name="New name">{name}</Fact>}
			{email && <Fact name="New email address">{email}</Fact>}
			{Object.entries({ "New permissions": permissions, Allow: allow, Deny: deny }).map(
				([title, list]) =>
					list &&
					list.length > 0 && (
						<Fact key={title} name={title}>
							<Permissions of={list} />
						</Fact>
					),
			)}
			{roleIds && (
				<Fact name="New roles">
					<RoleList ids={roleIds} />
				</Fact>
			)}
			{Object.entries({ "Gets the role": add, "Loses the role": remove }).map(
				([title, ids]) =>
					ids &&
					ids.length > 0 && (
						<Fact key={title} name={title}>
							<People ids={ids} nameOf={nameOf} />
						</Fact>
					),
			)}
			{settings.map(([key, value]) => (
				<Fact key={key} name={settingName(key)}>
					{describeSetting(key, value)}
				</Fact>
			))}
			{reset && reset.length > 0 && (
				<Fact name="Back to the default">{formatList(reset.map(settingName))}</Fact>
			)}
		</Facts>
	);
}
