import { Link, useSearch } from "@tanstack/react-router";
import { mayHere } from "../../shared/session/departments";
import { useMe } from "../../shared/session/session";
import { callerName, PeopleTable } from "../../shared/usage/PeopleTable";
import { Usage, UsageFilters } from "../../shared/usage/Usage";
import { Tab } from "./DepartmentPage";

export function UsageTab() {
	const search = useSearch({ from: "/app/department/usage" });
	const me = useMe();

	return (
		<Tab needs="files.view_department">
			{(departmentId) => (
				<div className="stack-wide">
					<UsageFilters search={search} />
					<Usage search={search} departmentId={departmentId} />
					<PeopleTable
						search={search}
						departmentId={departmentId}
						nameOf={(caller) =>
							!caller.isService && mayHere(me, "department.members", departmentId) ? (
								<Link
									to="/department/members/$id"
									params={{ id: caller.callerId }}
									search={({ department }) => ({ department })}
								>
									{callerName(caller)}
								</Link>
							) : (
								callerName(caller)
							)
						}
					/>
				</div>
			)}
		</Tab>
	);
}
