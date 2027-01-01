import { describe, expect, it } from "vitest";
import { forKeys } from "../KeyDialogs";
import { keyState, readRanges } from "../ranges";

describe("API keys", () => {
	it("take addresses however they are separated", () => {
		expect(readRanges(" 10.1.0.0/16,\n192.168.0.1/32  10.1.0.0/16\n")).toEqual([
			"10.1.0.0/16",
			"192.168.0.1/32",
		]);
		expect(readRanges("  \n")).toEqual([]);
	});

	it("are revoked before they are expired", () => {
		const now = Date.parse("2026-12-03T10:00:00Z");
		const [past, later] = ["2026-12-01T10:00:00Z", "2026-12-09T10:00:00Z"];

		expect(keyState({ revokedAt: null, expiresAt: later }, now)).toBe("working");
		expect(keyState({ revokedAt: null, expiresAt: past }, now)).toBe("expired");
		expect(keyState({ revokedAt: past, expiresAt: past }, now)).toBe("revoked");
	});

	it("are never offered what needs a person", () => {
		expect(forKeys(["files.open_others", "files.convert", "department.members"])).toEqual([
			"files.convert",
		]);
	});
});
