import type { inferOutput } from "@trpc/tanstack-react-query";
import type { trpc } from "../../shared/api/client";
import { count, formatList } from "../../shared/format";
import type { CellState } from "../../shared/ui/Cell";

export type Job = inferOutput<typeof trpc.jobs.byId>;
export type Task = inferOutput<typeof trpc.jobs.tasks>[number];

export function jobCell({ status, failedCount, completedCount }: Job): CellState {
	if (status === "active") return "working";
	if (status === "cancelled") return "stopped";
	if (failedCount > 0 && completedCount === 0) return "failed";

	return status === "failed" ? "failed" : "done";
}

/** "38 of 40 files converted, 2 failed." The words carry what the drawing shows. */
export function describeJob(job: Job): string {
	const { status, taskCount, completedCount, failedCount, cancelledCount } = job;
	const others = [
		failedCount > 0 && `${failedCount} failed`,
		cancelledCount > 0 && `${cancelledCount} stopped`,
	].filter((part) => part !== false);
	const rest = others.length > 0 ? `, ${formatList(others)}` : "";

	if (status === "active" && taskCount === 1) return "Converting your file";
	if (status === "active")
		return `${completedCount} of ${count(taskCount, "file")} converted${rest}`;
	if (completedCount === taskCount)
		return taskCount === 1 ? "Converted" : `All ${taskCount} files converted`;
	if (failedCount === taskCount)
		return taskCount === 1
			? "Could not be converted"
			: `None of ${taskCount} files could be converted`;
	if (cancelledCount === taskCount) return "Stopped";

	return `${completedCount} of ${count(taskCount, "file")} converted${rest}`;
}

const TASK_CELLS: Record<Task["status"], CellState> = {
	waiting: "waiting",
	queued: "waiting",
	running: "working",
	completed: "done",
	failed: "failed",
	cancelled: "stopped",
};
export const taskCell = ({ status }: Task): CellState => TASK_CELLS[status];

/** "holiday.heic and 3 more". */
export function jobTitle(firstFileName: string | null, taskCount: number): string {
	const name = firstFileName ?? "Deleted files";

	return taskCount > 1 ? `${name} and ${taskCount - 1} more` : name;
}

/** Who started it, for people who see more than their own. */
export function starterName({ startedBy }: Pick<Job, "startedBy">, me: { id: string }): string {
	if (!startedBy) return "A deleted account";
	if (startedBy.id === me.id) return "You";

	return startedBy.isService ? `${startedBy.name} (service account)` : startedBy.name;
}

const HOUR_MS = 60 * 60_000;

/** The server deletes originals some hours after the end, so nobody can convert them later. */
export const originalsAreStored = (
	{ finishedAt }: Pick<Job, "finishedAt">,
	inputKeepHours: number,
	now = Date.now(),
): boolean => finishedAt !== null && Date.parse(finishedAt) + inputKeepHours * HOUR_MS > now;
