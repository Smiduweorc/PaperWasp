import type { Permission } from "@paperwasp/backend/permissions";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams, useSearch } from "@tanstack/react-router";
import { trpc } from "../../shared/api/client";
import { Members } from "../../shared/department/Members";
import { Permissions } from "../../shared/department/Permissions";
import { SettingsForm } from "../../shared/department/SettingsForm";
import { may, mayHere } from "../../shared/session/departments";
import { useMe } from "../../shared/session/session";
import { Tabs } from "../../shared/ui/Page";
import { Detail } from "../../shared/ui/Split";
import { Loaded } from "../../shared/ui/States";
import { PeopleTable } from "../../shared/usage/PeopleTable";
import { Usage, UsageFilters } from "../../shared/usage/Usage";
import type { DEPARTMENT_TABS } from "../filters";
import { PersonName } from "../names";
import { InviteInstead } from "../people/Invite";
import { mayOpen } from "../places";
import { usePersonLink } from "../UsagePage";

type Tab = (typeof DEPARTMENT_TABS)[number];
const TABS: { tab: Tab; name: string; needs: Permission[] }[] = [
	{ tab: "members", name: "Members", needs: ["department.members"] },
	{ tab: "permissions", name: "Permissions", needs: ["department.overrides"] },
	{ tab: "limits", name: "Limits", needs: ["quotas.manage", "department.retention"] },
	{ tab: "usage", name: "Usage", needs: ["usage.view", "files.view_department"] },
];

function Content({ id, current }: { id: string; current: Tab }) {
	const search = useSearch({ from: "/app/departments/$id" });
	const personLink = usePersonLink();

	if (current === "permissions") return <Permissions departmentId={id} chosen={search.for} />;
	if (current === "limits") return <SettingsForm departmentId={id} />;
	if (current === "usage") {
		return (
			<div className="stack-wide">
				<UsageFilters search={search} />
				<Usage search={search} departmentId={id} />
				<PeopleTable search={search} departmentId={id} nameOf={personLink} />
			</div>
		);
	}

	return (
		<Members
			departmentId={id}
			search={search.search}
			whenNobody={(text) => <InviteInstead search={text} into={id} />}
			nameOf={(member) => <PersonName id={member.id} name={member.name} />}
		/>
	);
}

export function DepartmentPage() {
	const { id } = useParams({ from: "/app/departments/$id" });
	const { tab } = useSearch({ from: "/app/departments/$id" });
	const me = useMe();
	const departments = useQuery(trpc.departments.list.queryOptions());
	const department = departments.data?.find((one) => one.id === id);
	const isAdministrator = may(me, "administrator");
	const tabs = TABS.filter(({ needs }) =>
		needs.some((one) => isAdministrator || may(me, one) || mayHere(me, one, id)),
	);
	const current = tabs.find((one) => one.tab === tab)?.tab ?? tabs[0]?.tab;

	return (
		<Detail
			key={id}
			title={department?.name ?? "Department"}
			back={
				<Link to="/departments" resetScroll={false}>
					All departments
				</Link>
			}
		>
			<Loaded query={departments} what="the department">
				{() =>
					department ? (
						<>
							{mayOpen(me, "/conversions") && (
								<p>
									<Link to="/conversions" search={{ about: id }}>
										Conversions of this department
									</Link>
								</p>
							)}
							<Tabs label={department.name}>
								{tabs.map((one) => (
									<Link
										key={one.tab}
										to="/departments/$id"
										params={{ id }}
										search={{ tab: one.tab }}
										resetScroll={false}
										activeProps={{ "aria-current": undefined }}
										{...(one.tab === current && {
											"aria-current": "page" as const,
										})}
									>
										{one.name}
									</Link>
								))}
							</Tabs>
							{current && <Content key={current} id={id} current={current} />}
							{!current && (
								<p>You do not have permission to see more about this department.</p>
							)}
						</>
					) : (
						<p>
							This department does not exist, or you do not have permission to see it.
						</p>
					)
				}
			</Loaded>
		</Detail>
	);
}
