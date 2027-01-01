import { describe, expect, it } from "vitest";
import { inOrder } from "../order";
import type { Task } from "../words";

const task = (inputName: string, status: Task["status"]) => ({ inputName, status }) as Task;

describe("inOrder", () => {
	it("groups by state, and counts numbers in names", () => {
		const names = inOrder([
			task("Page 10", "completed"),
			task("Page 2", "completed"),
			task("b", "failed"),
			task("a", "queued"),
			task("z", "running"),
			task("Page 1", "waiting"),
		]).map(({ inputName }) => inputName);

		expect(names).toEqual(["z", "a", "Page 1", "b", "Page 2", "Page 10"]);
	});
});
