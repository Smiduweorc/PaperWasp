import { describe, expect, it } from "vitest";
import {
	type Access,
	can,
	canActOn,
	canEditRole,
	notGrantable,
	type Override,
	type Permission,
	type Role,
} from "../permissions";

const role = (id: string, position: number, ...permissions: Permission[]): Role => ({
	id,
	position,
	permissions,
});
const override = (
	target: { roleId: string } | { userId: string },
	allow: Permission[],
	deny: Permission[],
	departmentId = "hr",
): Override => ({ departmentId, roleId: null, userId: null, ...target, allow, deny });
const access = (change: Partial<Access> = {}): Access => ({
	userId: "ada",
	everyone: role("everyone", -1, "files.convert"),
	roles: [],
	departmentIds: ["hr"],
	overrides: [],
	...change,
});

const ADMIN = role("admin", 100, "administrator");
const CLERK = role("clerk", 10, "files.cancel_others");
const LEAD = role("lead", 20, "roles.manage", "people.view");

describe("can", () => {
	it.each<[string, Access, Permission, string | undefined, boolean]>([
		["Everyone's permission in your department", access(), "files.convert", "hr", true],
		["the same in somebody else's", access(), "files.convert", "sales", false],
		["the same without naming a department", access(), "files.convert", undefined, false],
		["a permission nobody gave you", access(), "roles.manage", undefined, false],
		["one from a role", access({ roles: [CLERK] }), "files.cancel_others", "hr", true],
		["an administrator, anywhere", access({ roles: [ADMIN] }), "files.convert", "sales", true],
		[
			"an administrator opening others' files",
			access({ roles: [ADMIN] }),
			"files.open_others",
			"hr",
			false,
		],
		[
			"an administrator given that permission too, as a member",
			access({ roles: [ADMIN, role("r", 1, "files.open_others")] }),
			"files.open_others",
			"hr",
			true,
		],
		[
			"the same outside their departments",
			access({ roles: [ADMIN, role("r", 1, "files.open_others")] }),
			"files.open_others",
			"sales",
			false,
		],
		[
			"a department that denies Everyone",
			access({ overrides: [override({ roleId: "everyone" }, [], ["files.convert"])] }),
			"files.convert",
			"hr",
			false,
		],
		[
			"a role allowed where Everyone is denied",
			access({
				roles: [CLERK],
				overrides: [
					override({ roleId: "clerk" }, ["files.convert"], []),
					override({ roleId: "everyone" }, [], ["files.convert"]),
				],
			}),
			"files.convert",
			"hr",
			true,
		],
		[
			"two roles that disagree: allow wins",
			access({
				roles: [CLERK, LEAD],
				overrides: [
					override({ roleId: "clerk" }, ["files.delete_others"], []),
					override({ roleId: "lead" }, [], ["files.delete_others"]),
				],
			}),
			"files.delete_others",
			"hr",
			true,
		],
		[
			"a person denied what their role allows",
			access({
				roles: [CLERK],
				overrides: [override({ userId: "ada" }, [], ["files.cancel_others"])],
			}),
			"files.cancel_others",
			"hr",
			false,
		],
		[
			"an override for a role you do not have",
			access({ overrides: [override({ roleId: "clerk" }, ["files.delete_others"], [])] }),
			"files.delete_others",
			"hr",
			false,
		],
		[
			"another department's override",
			access({
				overrides: [override({ roleId: "everyone" }, ["files.delete_others"], [], "sales")],
			}),
			"files.delete_others",
			"hr",
			false,
		],
	])("%s", (_name, who, permission, departmentId, expected) => {
		expect(can(who, permission, departmentId)).toBe(expected);
	});
});

describe("raising your own rights", () => {
	const lead = access({ roles: [LEAD, CLERK] });

	it("reaches only people below your highest role, never yourself", () => {
		expect(canActOn(lead, { userId: "bob", roles: [CLERK] })).toBe(true);
		expect(canActOn(lead, { userId: "bob", roles: [LEAD] })).toBe(false);
		expect(canActOn(lead, { userId: "bob", roles: [ADMIN] })).toBe(false);
		expect(canActOn(access({ roles: [ADMIN] }), { userId: "ada", roles: [] })).toBe(false);
	});

	it("edits only lower roles that you do not hold", () => {
		expect(canEditRole(lead, role("other", 5))).toBe(true);
		expect(canEditRole(lead, CLERK)).toBe(false);
		expect(canEditRole(lead, LEAD)).toBe(false);
		expect(canEditRole(lead, ADMIN)).toBe(false);
	});

	it("hands out only what you have", () => {
		expect(notGrantable(lead, ["people.view", "administrator", "settings.manage"])).toEqual([
			"administrator",
			"settings.manage",
		]);
		expect(notGrantable(access({ roles: [ADMIN] }), ["settings.manage"])).toEqual([]);
	});

	it("counts a department's deny when handing out there", () => {
		const denied = access({
			roles: [CLERK],
			overrides: [override({ roleId: "clerk" }, [], ["files.cancel_others"])],
		});

		expect(notGrantable(denied, ["files.cancel_others"], "hr")).toEqual([
			"files.cancel_others",
		]);
	});
});
