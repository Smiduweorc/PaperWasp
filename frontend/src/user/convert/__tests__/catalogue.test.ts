import { describe, expect, it } from "vitest";
import {
	applicableOptions,
	type Catalogue,
	commonTargets,
	formatOf,
	offeredOptions,
	suggest,
	targetsFor,
} from "../catalogue";

const CATALOGUE: Catalogue = {
	conversions: [
		{
			family: "image",
			from: ["png", "jpeg", "heic"],
			to: ["png", "jpeg"],
			options: ["quality"],
		},
		{ family: "document", from: ["docx", "odt"], to: ["pdf", "docx", "odt"], options: [] },
		{ family: "document", from: ["xlsx"], to: ["pdf", "csv"], options: [] },
		{ family: "document", from: ["pdf"], to: ["txt"], options: [] },
		{ family: "document", from: ["pdf"], to: ["png", "jpeg"], options: ["dpi"] },
	],
	options: {
		quality: { type: "integer", min: 1, max: 100 },
		dpi: { type: "integer", min: 36, max: 600 },
	},
};

describe("formatOf", () => {
	it.each([
		["IMG_0412.HEIC", "heic"],
		["scan.jpg", "jpeg"],
		["archive.tar.docx", "docx"],
		["notes", undefined],
		["setup.exe", undefined],
		["png", undefined],
	])("%s is %s", (name, format) => {
		expect(formatOf(CATALOGUE, name)).toBe(format);
	});
});

describe("targetsFor", () => {
	it("lets pictures keep their format, and nothing else", () => {
		expect(targetsFor(CATALOGUE, "png", null)).toEqual(["png", "jpeg"]);
		expect(targetsFor(CATALOGUE, "docx", null)).toEqual(["pdf", "odt"]);
	});

	it("joins the groups of one source format", () => {
		expect(targetsFor(CATALOGUE, "pdf", null)).toEqual(["txt", "png", "jpeg"]);
	});

	it("leaves out what the department does not allow", () => {
		expect(targetsFor(CATALOGUE, "docx", ["odt"])).toEqual(["odt"]);
		expect(targetsFor(CATALOGUE, "docx", [])).toEqual([]);
	});
});

describe("commonTargets", () => {
	it("offers only what every file can become", () => {
		expect(commonTargets(CATALOGUE, ["docx", "xlsx"], null)).toEqual(["pdf"]);
		expect(commonTargets(CATALOGUE, ["docx", "heic"], null)).toEqual([]);
		expect(commonTargets(CATALOGUE, [], null)).toEqual([]);
	});
});

describe("suggest", () => {
	it("prefers the last choice while it is still on offer", () => {
		expect(suggest("heic", ["png", "jpeg"], "png")).toBe("png");
		expect(suggest("heic", ["png", "jpeg"], "webp")).toBe("jpeg");
	});

	it("falls back to the first target, or none", () => {
		expect(suggest("docx", ["odt"], undefined)).toBe("odt");
		expect(suggest("docx", [], undefined)).toBeUndefined();
	});
});

describe("options", () => {
	it("offers what applies to at least one file, and sends each file only its own", () => {
		const picture = { from: "heic", to: "jpeg" };
		const pages = { from: "pdf", to: "png" };

		expect(offeredOptions(CATALOGUE, [picture, pages])).toEqual(["quality", "dpi"]);
		expect(offeredOptions(CATALOGUE, [{ from: "docx", to: "pdf" }])).toEqual([]);
		expect(applicableOptions(CATALOGUE, pages, { quality: 80, dpi: 150 })).toEqual({
			dpi: 150,
		});
	});
});
