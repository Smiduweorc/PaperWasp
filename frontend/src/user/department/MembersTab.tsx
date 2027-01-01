import { Link, Outlet, useMatchRoute, useSearch } from "@tanstack/react-router";
import { Members } from "../../shared/department/Members";
import { recordLink } from "../../shared/ui/Records";
import { Split } from "../../shared/ui/Split";
import { Tab } from "./DepartmentPage";

export function MembersTab() {
	const { search } = useSearch({ from: "/app/department/members" });
	const isOpen = useMatchRoute()({ to: "/department/members/$id" }) !== false;

	return (
		<Tab needs="department.members">
			{(departmentId) => (
				<Split
					list={
						<Members
							departmentId={departmentId}
							search={search}
							nameOf={({ id, name }) => (
								<Link
									to="/department/members/$id"
									params={{ id }}
									search={(old) => old}
									resetScroll={false}
									className={recordLink}
								>
									{name}
								</Link>
							)}
						/>
					}
					detail={isOpen && <Outlet />}
				/>
			)}
		</Tab>
	);
}
