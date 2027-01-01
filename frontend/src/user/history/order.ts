import type { Task } from "./words";

const RANKS: Record<Task["status"], number> = {
	running: 0,
	queued: 1,
	waiting: 1,
	failed: 2,
	cancelled: 3,
	completed: 4,
};
const { compare } = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** What is going on first, what is done last. Inside a group "Page 2" before "Page 10". */
export const inOrder = (tasks: readonly Task[]): Task[] =>
	[...tasks].sort(
		(a, b) => RANKS[a.status] - RANKS[b.status] || compare(a.inputName, b.inputName),
	);
