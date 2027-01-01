import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("src/shared/styles/tokens.css", "utf8");

function token(name: string, theme: "light" | "dark"): string {
	const value = new RegExp(`--${name}: ([^;]+);`).exec(css)?.[1] ?? "";
	const [light = "", dark = light] = value.match(/#[0-9a-f]{6}/g) ?? [];

	return theme === "light" ? light : dark;
}

function luminance(hex: string): number {
	const [r = 0, g = 0, b = 0] = [1, 3, 5]
		.map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255)
		.map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));

	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
	const [low = 0, high = 0] = [luminance(a), luminance(b)].sort((x, y) => x - y);

	return (high + 0.05) / (low + 0.05);
}

const SURFACES = ["page", "surface", "sunken", "raised"];
const TEXT: [string, string[]][] = [
	["text", [...SURFACES, "amber-soft", "red-soft", "guide-soft"]],
	["muted", [...SURFACES, "guide-soft"]],
	["amber", SURFACES],
	["red", SURFACES],
	["guide", ["page", "surface", "raised"]],
	["on-ink", ["ink", "ink-hover"]],
	["on-red", ["red", "red-hover"]],
	["on-guide-soft", ["guide-soft"]],
	["on-amber-soft", ["amber-soft"]],
	["on-red-soft", ["red-soft"]],
	["rail-text", ["rail", "rail-raised"]],
	["rail-muted", ["rail", "rail-raised"]],
	["rail", ["rail-text"]],
];
const SHAPES: [string, string[]][] = [
	["control", SURFACES],
	["amber-fill", ["page", "surface", "raised"]],
	["guide", [...SURFACES, "amber-soft", "red-soft"]],
	["rail-guide", ["rail", "rail-raised"]],
	["chart", ["page", "surface"]],
	["chart-bad", ["page", "surface"]],
];

describe.each(["light", "dark"] as const)("%s theme", (theme) => {
	const measured = (pairs: typeof TEXT) =>
		pairs.flatMap(([front, backs]) =>
			backs.map((back) => ({
				pair: `${front} on ${back}`,
				ratio: contrast(token(front, theme), token(back, theme)),
			})),
		);

	it("has readable text on every surface it appears on", () => {
		expect(measured(TEXT).filter(({ ratio }) => ratio < 4.5)).toEqual([]);
	});

	it("has controls and marks that stand out from what they sit on", () => {
		expect(measured(SHAPES).filter(({ ratio }) => ratio < 3)).toEqual([]);
	});
});

it("computes the contrast of black on white", () => {
	expect(contrast("#000000", "#ffffff")).toBeCloseTo(21);
});
