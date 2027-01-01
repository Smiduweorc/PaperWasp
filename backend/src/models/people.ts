import { type } from "arktype";
import { DEPARTMENT_PERMISSIONS, PERMISSIONS } from "../auth/permissions";
import { Name, PersonName } from "./name";

export const Reason = type("3 <= string <= 500").describe("a reason of 3 to 500 characters");
const PermissionList = type.enumerated(...PERMISSIONS).array();
const DepartmentPermissionList = type.enumerated(...DEPARTMENT_PERMISSIONS).array();

export const ListPeopleInput = type({
	/** Matches part of the name or email address. */
	"search?": "string <= 100",
	"limit?": "1 <= number.integer <= 100",
	"cursor?": "string.uuid",
});
export const InviteInput = type({ email: "string.email <= 254", name: PersonName });
export const PersonInput = type({ userId: "string.uuid" });
export const NamesInput = type({ ids: "string.uuid[] <= 100" });
export const PersonReasonInput = type({ userId: "string.uuid", reason: Reason });
export const EditPersonInput = type({
	userId: "string.uuid",
	"name?": Name,
	"email?": "string.email <= 254",
	reason: Reason,
});
export const SetRolesInput = type({
	userId: "string.uuid",
	roleIds: "string.uuid[] <= 50",
	/** Required when a second person has to approve. The same goes for the two below. */
	"reason?": Reason,
});

export const CreateRoleInput = type({
	name: Name,
	permissions: PermissionList,
	"reason?": Reason,
});
export const UpdateRoleInput = type({
	roleId: "string.uuid",
	"name?": Name,
	"permissions?": PermissionList,
	"reason?": Reason,
});
export const RoleInput = type({ roleId: "string.uuid" });
export const RoleMembersInput = type({
	roleId: "string.uuid",
	"search?": "string <= 100",
	"limit?": "1 <= number.integer <= 100",
	"cursor?": "string.uuid",
});
export const ChangeMembersInput = type({
	roleId: "string.uuid",
	add: "string.uuid[] <= 100",
	remove: "string.uuid[] <= 100",
	"reason?": Reason,
});
/** Highest first. Must name every role below the caller's own rank. */
export const ReorderRolesInput = type({ roleIds: "string.uuid[] <= 200" });

export const CreateDepartmentInput = type({ name: Name });
export const DepartmentInput = type({ departmentId: "string.uuid" });
export const FindPeopleInput = type({ departmentId: "string.uuid", search: "2 <= string <= 100" });
export const MemberInput = type({
	departmentId: "string.uuid",
	userId: "string.uuid",
	member: "boolean",
});
export const OverrideInput = type({
	departmentId: "string.uuid",
	target: type({ roleId: "string.uuid" }).or({ userId: "string.uuid" }),
	allow: DepartmentPermissionList,
	deny: DepartmentPermissionList,
	"reason?": Reason,
});
