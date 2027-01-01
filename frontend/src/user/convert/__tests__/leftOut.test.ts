import { describe, expect, it } from "vitest";
import { whyLeftOut } from "../store";

const formatOf = (name: string) => (name.endsWith(".heic") ? "heic" : undefined);
const photo = { name: "a.heic", size: 5 };

describe("whyLeftOut", () => {
	it("takes what the department accepts", () => {
		expect(whyLeftOut(photo, formatOf, null)).toBeUndefined();
		expect(whyLeftOut(photo, formatOf, ["heic"])).toBeUndefined();
	});

	it("says which type is not accepted", () => {
		expect(whyLeftOut(photo, formatOf, ["docx"])).toBe(
			"Your department does not accept HEIC files.",
		);
	});

	it("refuses unknown and empty files", () => {
		expect(whyLeftOut({ name: "a.xyz", size: 5 }, formatOf, null)).toMatch(/cannot convert/);
		expect(whyLeftOut({ ...photo, size: 0 }, formatOf, null)).toMatch(/^Empty/);
	});
});
