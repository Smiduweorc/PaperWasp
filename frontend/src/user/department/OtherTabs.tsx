import { useSearch } from "@tanstack/react-router";
import { Permissions } from "../../shared/department/Permissions";
import { SettingsForm } from "../../shared/department/SettingsForm";
import { Tab } from "./DepartmentPage";

export function PermissionsTab() {
	const { for: chosen } = useSearch({ from: "/app/department/permissions" });

	return (
		<Tab needs="department.overrides">
			{(departmentId) => <Permissions departmentId={departmentId} chosen={chosen} />}
		</Tab>
	);
}

export const LimitsTab = () => (
	<Tab needs="department.retention">
		{(departmentId) => <SettingsForm departmentId={departmentId} />}
	</Tab>
);
