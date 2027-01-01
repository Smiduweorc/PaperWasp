import type { DepartmentPermission } from "@paperwasp/backend/permissions";
import { Link, Navigate, Outlet } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useDepartmentNames } from "../../shared/session/departments";
import { useMe } from "../../shared/session/session";
import { NoAccess } from "../../shared/ui/Lost";
import { Page, Tabs } from "../../shared/ui/Page";
import { departmentTabs, useDepartment } from "../department";
import { DepartmentSelect } from "../Frame";

export function DepartmentPage() {
	const me = useMe();
	const id = useDepartment();
	const { nameOf } = useDepartmentNames();
	const tabs = departmentTabs(me, id);

	if (tabs.length === 0) return <NoAccess way={<Link to="/convert">Go to Convert</Link>} />;

	return (
		<Page
			title="Department"
			action={
				me.departments.length > 1 ? (
					<DepartmentSelect />
				) : (
					<p className="muted">{nameOf(id)}</p>
				)
			}
		>
			<Tabs label="Department">
				{tabs.map(({ to, name }) => (
					<Link key={to} to={to} search={({ department }) => ({ department })}>
						{name}
					</Link>
				))}
			</Tabs>
			<Outlet />
		</Page>
	);
}

/** Members, or what comes first for somebody who may not see them. */
export function FirstTab() {
	const me = useMe();
	const [first] = departmentTabs(me, useDepartment());

	return first && <Navigate to={first.to} replace />;
}

/** A tab of a department in which the person may see it. */
export function Tab({
	needs,
	children,
}: {
	needs: DepartmentPermission;
	children: (departmentId: string) => ReactNode;
}) {
	const me = useMe();
	const id = useDepartment();

	if (id && departmentTabs(me, id).some((tab) => tab.needs === needs)) {
		// Nothing typed for one department may be sent to another.
		return <div key={id}>{children(id)}</div>;
	}

	return (
		<>
			<p>
				You do not have permission to see this page for this department. Ask an
				administrator if you need it.
			</p>
			<p>
				<Link to="/department">Go to the pages you can open</Link>
			</p>
		</>
	);
}
