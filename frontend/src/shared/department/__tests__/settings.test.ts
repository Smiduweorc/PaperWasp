import { describe, expect, it } from "vitest";
import { inheritedBy } from "../overrides";
import { allFormats, describeChange, findSettings } from "../settingFields";

describe("describeChange", () => {
	it("names only the formats that go", () => {
		const all = allFormats("allowedInputs");
		const less = all.filter((format) => format !== "toml");

		expect(describeChange("allowedInputs", null, less as never)).toBe(
			"no longer accepted: TOML",
		);
	});

	it("shows the old value beside the new one", () => {
		expect(describeChange("jobHistoryDays", 30, 7)).toBe("30 days to 7 days");
	});
});

describe("findSettings", () => {
	it.each([
		["virus", "virusScan"],
		["scan", "virusScan"],
		["retention", "resultKeepHours"],
		["storage", "maxStoredBytes"],
		["formats", "allowedInputs"],
	])("finds %s", (word, key) => {
		expect(findSettings(word).map((found) => found.key)).toContain(key);
	});
});

describe("inheritedBy", () => {
	const everyone = { id: "all", permissions: ["files.convert"] };
	const role = { id: "dev", permissions: [] };
	const has = (everyoneHere?: { allow: string[]; deny: string[] }) =>
		inheritedBy("files.convert", "dev", {
			role,
			everyone,
			everyoneHere: everyoneHere as never,
		});

	it("counts what everyone has", () => expect(has()).toBe(true));
	it("lets the rule for everyone in the department go first", () =>
		expect(has({ allow: [], deny: ["files.convert"] })).toBe(false));
});
