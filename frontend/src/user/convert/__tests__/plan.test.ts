import { describe, expect, it } from "vitest";
import type { Catalogue } from "../catalogue";
import { planLines, targetOf } from "../plan";

const CATALOGUE: Catalogue = {
	conversions: [
		{ family: "image", from: ["png", "jpeg", "heic"], to: ["png", "jpeg"], options: [] },
		{ family: "document", from: ["docx", "xlsx"], to: ["pdf"], options: [] },
		{ family: "document", from: ["docx"], to: ["odt"], options: [] },
	],
	options: {},
};

describe("planLines", () => {
	it("asks once when every file can become the same, with the usual format chosen", () => {
		expect(planLines(CATALOGUE, ["docx", "xlsx"], null, {}, {})).toEqual([
			{ from: ["docx", "xlsx"], targets: ["pdf"], value: "pdf" },
		]);
	});

	it("asks for each format when nothing fits all", () => {
		expect(
			planLines(CATALOGUE, ["heic", "docx"], null, {}, {}).map(({ value }) => value),
		).toEqual(["jpeg", "pdf"]);
	});

	it("keeps photos that are JPEG already, in whatever order they came", () => {
		for (const formats of [
			["jpeg", "heic"],
			["heic", "jpeg"],
			["jpeg", "heic", "docx"],
		]) {
			const lines = planLines(CATALOGUE, formats, null, {}, {});

			expect(targetOf({ key: "a", from: "jpeg" }, lines, {})).toBe("jpeg");
		}
	});

	it("prefers today's choice to an earlier one, and that to the usual one", () => {
		const value = (chosen: Record<string, string>, last: Record<string, string>) =>
			planLines(CATALOGUE, ["docx"], null, chosen, last)[0]?.value;

		expect(value({}, { docx: "odt" })).toBe("odt");
		expect(value({ docx: "pdf" }, { docx: "odt" })).toBe("pdf");
	});

	it("drops a choice that the department does not allow", () => {
		expect(planLines(CATALOGUE, ["docx"], ["pdf"], { docx: "odt" }, {})[0]?.value).toBe("pdf");
		expect(planLines(CATALOGUE, ["docx"], ["png"], {}, {})[0]?.value).toBeUndefined();
	});
});

describe("targetOf", () => {
	const lines = planLines(CATALOGUE, ["docx", "xlsx"], null, {}, {});

	it("takes the file's own choice first", () => {
		expect(targetOf({ key: "a", from: "docx" }, lines, { a: "odt" })).toBe("odt");
		expect(targetOf({ key: "b", from: "docx" }, lines, { a: "odt" })).toBe("pdf");
	});
});
