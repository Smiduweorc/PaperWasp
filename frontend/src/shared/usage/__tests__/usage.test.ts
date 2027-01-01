import { describe, expect, it } from "vitest";
import { toCsv } from "../csv";
import { rangeOf, readUsageSearch } from "../period";
import { describeChange, labelledPlaces, ticks } from "../scale";

describe("rangeOf", () => {
	const now = new Date(2026, 11, 3, 14, 20);

	it("counts whole days back from today and ends at the next full hour", () => {
		expect(rangeOf({ period: "7d" }, now)).toEqual({
			from: new Date(2026, 10, 27).toISOString(),
			to: new Date(2026, 11, 3, 15).toISOString(),
		});
		expect(rangeOf({ period: "today" }, now)?.from).toBe(new Date(2026, 11, 3).toISOString());
	});

	it("includes the last day of an own range, and waits until it is complete", () => {
		expect(rangeOf({ period: "own", from: "2026-11-01", to: "2026-11-30" })).toEqual({
			from: new Date(2026, 10, 1).toISOString(),
			to: new Date(2026, 11, 1).toISOString(),
		});
		expect(rangeOf({ period: "own", from: "2026-11-01" })).toBeUndefined();
		expect(rangeOf({ period: "own", from: "2026-11-02", to: "2026-11-01" })).toBeUndefined();
	});

	it("ignores nonsense in the address", () => {
		expect(readUsageSearch({ period: "x", from: "1.1.", sort: "name", offset: -5 })).toEqual(
			{},
		);
	});
});

describe("ticks", () => {
	it("are round and reach the highest value", () => {
		expect(ticks(0)).toEqual([0]);
		expect(ticks(1)).toEqual([0, 1]);
		expect(ticks(94)).toEqual([0, 50, 100]);
		expect(ticks(1240)).toEqual([0, 500, 1000, 1500]);
	});

	it("are round in the unit people read for sizes", () => {
		expect(ticks(5 * 1024 ** 3, { bytes: true })).toEqual(
			[0, 2, 4, 6].map((gb) => gb * 1024 ** 3),
		);
	});
});

describe("labelledPlaces", () => {
	it("leaves out labels that would touch", () => {
		expect(labelledPlaces(7, 700, 60)).toEqual([0, 1, 2, 3, 4, 5, 6]);
		expect(labelledPlaces(30, 300, 60)).toEqual([0, 6, 12, 18, 24]);
	});
});

describe("describeChange", () => {
	it.each([
		[120, 100, "20% more than before"],
		[50, 100, "50% less than before"],
		[100, 100, "about the same as before"],
		[5, 0, "0 in the period before"],
	])("%i after %i is %s", (now, before, text) => {
		expect(describeChange(now, before)).toBe(text);
	});
});

describe("toCsv", () => {
	it("quotes what needs it and never writes a formula", () => {
		expect(
			toCsv(
				["Name", "Files"],
				[
					['Eva "Evi", Ltd', 3],
					["=cmd()", 1],
					["+49", 1],
					["-1", 1],
					["@x", null],
				],
			),
		).toBe(`Name,Files\r\n"Eva ""Evi"", Ltd",3\r\n'=cmd(),1\r\n'+49,1\r\n'-1,1\r\n'@x,\r\n`);
	});
});
