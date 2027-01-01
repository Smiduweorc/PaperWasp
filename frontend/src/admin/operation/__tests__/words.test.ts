import { describe, expect, it } from "vitest";
import { whyFailsAgain } from "../words";

const attempts = (...codes: (string | null)[]) => codes.map((errorCode) => ({ errorCode }));

describe("whyFailsAgain", () => {
	it.each(["invalid_input", "encrypted_input", "infected"])("knows that %s stays", (code) => {
		expect(whyFailsAgain(code, attempts(code))).toBeDefined();
	});

	it("sees the same error on every attempt", () => {
		expect(whyFailsAgain("timeout", attempts("timeout", "timeout", "timeout"))).toMatch(
			/^All 3/,
		);
	});

	it("gives a changing or a first error another chance", () => {
		expect(whyFailsAgain("timeout", attempts("timeout", "out_of_memory"))).toBeUndefined();
		expect(whyFailsAgain("timeout", attempts("timeout"))).toBeUndefined();
		expect(whyFailsAgain("timeout", [])).toBeUndefined();
	});
});
