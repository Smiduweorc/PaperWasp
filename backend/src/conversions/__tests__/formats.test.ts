import { readdir, readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { findConversion, INPUT_FORMATS, TARGET_FORMATS } from "../catalogue";
import { CHECKED_BYTES, contentMatches, formatFromName, mismatchMessage } from "../formats";

const folder = new URL("../../../../worker/internal/e2e/fixtures/", import.meta.url);
const start = async (name: string) =>
	(await readFile(new URL(name, folder))).subarray(0, CHECKED_BYTES);

it("has a real file of every format", async () => {
	const names = await readdir(folder);

	expect(INPUT_FORMATS.filter((format) => !names.includes(`${format}.${format}`))).toEqual([]);
});

it("has as many formats as the README says", async () => {
	const readme = await readFile(new URL("../../../../README.md", import.meta.url), "utf8");
	const conversions = INPUT_FORMATS.flatMap((from) =>
		TARGET_FORMATS.filter((to) => findConversion(from, to)),
	);

	expect(readme).toContain(
		`Reads ${INPUT_FORMATS.length} formats and writes ${TARGET_FORMATS.length}, in ${conversions.length} [`,
	);
});

it.each([...INPUT_FORMATS])("accepts a real %s file by its first bytes", async (format) => {
	expect(await contentMatches(format, await start(`${format}.${format}`))).toBe(true);
});

it("refuses a file with another name than its content", async () => {
	expect(await contentMatches("png", await start("jpeg.jpeg"))).toBe(false);
	expect(await contentMatches("tiff", await start("png.png"))).toBe(false);
	expect(await contentMatches("tiff", await start("csv.csv"))).toBe(false);
	expect(await contentMatches("csv", await start("tiff.tiff"))).toBe(false);
	expect(await contentMatches("pdf", await start("md.md"))).toBe(false);
});

it("knows the other names of a format", () => {
	expect(formatFromName("Scan.TIF")).toBe("tiff");
	expect(formatFromName("photo.jpg")).toBe("jpeg");
	expect(formatFromName("paper.latex")).toBe("tex");
	expect(formatFromName("guide.rest")).toBe("rst");
	expect(formatFromName("run.exe")).toBeUndefined();
	expect(formatFromName("no-ending")).toBeUndefined();
});

it("says what to do about a protected Office file", async () => {
	expect(await mismatchMessage("docx", await start("encrypted.docx"))).toContain(
		"has a password",
	);
	expect(await mismatchMessage("docx", await start("png.png"))).toBe(
		"This is a PNG file, but its name says DOCX. Change the ending to .png and upload it again.",
	);
	expect(await mismatchMessage("pdf", new Uint8Array(100))).toContain("damaged");
});
