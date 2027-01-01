import { describe, expect, it } from "vitest";
import { eventFacts } from "../eventFacts";
import { eventTitle } from "../eventTitle";
import { type Names, requestTitle } from "../requests";

const KNOWN: Record<string, string> = {
	omar: "Omar Haddad",
	lin: "Lin Zhao",
	dev: "Developer",
	admin: "Administrator",
	art: "Design",
};
const nameOf = (id: string) => KNOWN[id] ?? "?";
const NAMES: Names = { person: nameOf, role: nameOf, department: nameOf };

const event = (action: string, targetType: string, targetId: string, detail: object) => ({
	action,
	targetType,
	targetId,
	departmentId: "art",
	detail: detail as Record<string, unknown>,
});

describe("eventTitle", () => {
	it("says whom it was about", () => {
		const title = (action: string, detail: object) =>
			eventTitle(event(action, "user", "omar", detail), NAMES);

		expect(title("person.role_given", { role: { id: "dev", name: "Developer" } })).toBe(
			"Gave Omar Haddad the role Developer",
		);
		expect(title("person.roles_changed", { from: ["dev"], to: ["dev", "admin"] })).toBe(
			"Gave Omar Haddad the role Administrator",
		);
		expect(title("department.member_added", {})).toBe("Added Omar Haddad to Design");
	});

	it("uses the recorded name of what is gone by now", () => {
		expect(eventTitle(event("role.deleted", "role", "x", { name: "Testers" }), NAMES)).toBe(
			"Deleted the role Testers",
		);
	});

	it("names the permission that somebody did not have", () => {
		expect(eventTitle(event("people.view", "", "", {}), NAMES)).toMatch(
			/^Tried without permission: [A-Z]/,
		);
	});
});

describe("eventFacts", () => {
	it("shows only what is different, in words", () => {
		const from = { name: "Developer", permissions: ["files.convert", "usage.view"] };
		const to = { name: "Developer", permissions: ["files.convert", "roles.manage"] };
		const facts = eventFacts(event("role.changed", "role", "dev", { from, to }), NAMES);

		expect(facts.map(({ name }) => name)).toEqual(["Permissions added", "Permissions removed"]);
	});

	it("leaves out what only the raw data can say", () => {
		const facts = eventFacts(
			event("x", "user", "omar", { odd: { a: 1 }, reason: "Moved" }),
			NAMES,
		);

		expect(facts).toEqual([{ name: "Reason", values: ["Moved"] }]);
	});
});

describe("requestTitle", () => {
	it("says what an approver decides about", () => {
		expect(
			requestTitle("person.set_roles", { userId: "omar", roleIds: ["admin"] }, NAMES),
		).toBe("Make Omar Haddad an Administrator");
		expect(
			requestTitle(
				"role.change_members",
				{ roleId: "dev", add: ["omar"], remove: ["lin"] },
				NAMES,
			),
		).toBe("Give Omar Haddad the role Developer, and remove the role Developer from Lin Zhao");
		expect(requestTitle("person.edit", { userId: "omar", email: "o@example.com" }, NAMES)).toBe(
			"Change the email address of Omar Haddad to o@example.com",
		);
	});
});
