import { describe, expect, it } from "vitest";
import { changedStances, NO_RULE, toRule, toStances, whyLocked } from "../overrides";

describe("department permissions", () => {
	it("survive the way through the grid and back", () => {
		const rule = {
			allow: ["files.convert"],
			deny: ["files.open_others", "department.members"],
		} as const;
		const { allow, deny } = toRule(toStances(rule));

		expect(allow).toEqual(["files.convert"]);
		expect([...deny].sort()).toEqual(["department.members", "files.open_others"]);
		expect(toRule(toStances(NO_RULE))).toEqual({ allow: [], deny: [] });
	});

	it("name what was changed", () => {
		const before = toStances({ allow: ["files.convert"], deny: [] });
		const after = {
			...before,
			"files.convert": "inherit",
			"department.webhooks": "deny",
		} as const;

		expect(changedStances(before, before)).toEqual([]);
		expect(changedStances(before, after)).toEqual(["files.convert", "department.webhooks"]);
	});
});

describe("whyLocked", () => {
	const caller = { held: ["files.convert", "department.webhooks"], isAdministrator: false };

	it("locks what the caller does not hold", () => {
		expect(
			whyLocked("files.convert", "deny", { ...caller, isEveryone: false }),
		).toBeUndefined();
		expect(whyLocked("files.open_others", "allow", { ...caller, isEveryone: false })).toMatch(
			"do not have",
		);
	});

	it("never offers Everyone more than converting and seeing", () => {
		const admin = { held: [], isAdministrator: true, isEveryone: true };

		expect(whyLocked("files.convert", "allow", admin)).toBeUndefined();
		expect(whyLocked("department.webhooks", "allow", admin)).toMatch("everyone");
		expect(whyLocked("department.webhooks", "deny", admin)).toBeUndefined();
	});
});
