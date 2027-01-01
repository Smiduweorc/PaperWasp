import { Link, Outlet } from "@tanstack/react-router";
import { ConfirmCodes } from "../shared/session/ConfirmCodes";
import { useDepartmentNames } from "../shared/session/departments";
import { useMe } from "../shared/session/session";
import { SelectField } from "../shared/ui/Field";
import { useSetSearch } from "../shared/ui/listSearch";
import { PlaceIcon } from "../shared/ui/PlaceIcon";
import { placeClass, Shell } from "../shared/ui/Shell";
import { departmentTabs, rememberDepartment, useDepartment } from "./department";

function Places() {
	const me = useMe();
	const department = useDepartment();

	return (
		<>
			<Link to="/convert" className={placeClass}>
				<PlaceIcon name="convert" />
				Convert
			</Link>
			<Link to="/history" className={placeClass}>
				<PlaceIcon name="history" />
				History
			</Link>
			{departmentTabs(me, department).length > 0 && (
				<Link to="/department" className={placeClass}>
					<PlaceIcon name="department" />
					Department
				</Link>
			)}
			<Link to="/account" className={placeClass}>
				<PlaceIcon name="account" />
				Account
			</Link>
		</>
	);
}

/** Only for the few people who work in more than one. */
export function DepartmentSelect() {
	const { departments } = useMe();
	const { nameOf } = useDepartmentNames();
	const current = useDepartment();
	const setSearch = useSetSearch();

	if (departments.length < 2) return null;

	return (
		<SelectField
			label="Department"
			value={current}
			onChange={({ target }) => {
				rememberDepartment(target.value);
				void setSearch({ department: target.value });
			}}
		>
			{departments.map(({ id }) => (
				<option key={id} value={id}>
					{nameOf(id) ?? "Loading..."}
				</option>
			))}
		</SelectField>
	);
}

export function Frame() {
	return (
		<Shell name="PaperWasp" places={<Places />} small="bar">
			<Outlet />
			<ConfirmCodes />
		</Shell>
	);
}
