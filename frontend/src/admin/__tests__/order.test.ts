import { describe, expect, it } from "vitest";
import { moved } from "../roles/order";

describe("moved", () => {
	it("moves up and down and keeps the others in order", () => {
		expect(moved(["a", "b", "c", "d"], 3, 0)).toEqual(["d", "a", "b", "c"]);
		expect(moved(["a", "b", "c", "d"], 0, 2)).toEqual(["b", "c", "a", "d"]);
		expect(moved(["a", "b"], 5, 0)).toEqual(["a", "b"]);
	});
});
