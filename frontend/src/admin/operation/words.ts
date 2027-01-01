import type { inferOutput } from "@trpc/tanstack-react-query";
import type { trpc } from "../../shared/api/client";
import { explainError } from "../../shared/errorCodes";
import { formatName } from "../../shared/formats";
import type { CellState } from "../../shared/ui/Cell";

export type Task = inferOutput<typeof trpc.operation.tasks>[number];

export const TASK_WORDS: Record<Task["status"], { cell: CellState; name: string }> = {
	waiting: { cell: "waiting", name: "Waiting" },
	queued: { cell: "working", name: "About to start" },
	running: { cell: "working", name: "Converting" },
	completed: { cell: "done", name: "Converted" },
	failed: { cell: "failed", name: "Failed" },
	cancelled: { cell: "stopped", name: "Stopped" },
};

/** The file itself is the reason, so the converter will say the same again. */
const FILE_IS_THE_REASON: Record<string, string> = {
	invalid_input:
		"The file is damaged or has the wrong ending, so it will probably fail again. Ask the person to save it again in the program it comes from and upload the new copy.",
	encrypted_input:
		"The file has a password, so it will probably fail again. Ask the person to upload a copy without the password.",
	infected:
		"The virus scan found something in this file and will probably block it again. Find out where the file came from.",
};

/** Why another attempt will probably end the same way, and what to do instead. */
export function whyFailsAgain(
	errorCode: string | null,
	attempts: readonly { errorCode: string | null }[],
): string | undefined {
	const reason = FILE_IS_THE_REASON[errorCode ?? ""];
	if (reason) return reason;

	const [first, ...others] = attempts;
	const isAlwaysTheSame =
		others.length > 0 && others.every((one) => one.errorCode === first?.errorCode);

	return first?.errorCode && isAlwaysTheSame
		? `All ${attempts.length} attempts ended with the same error, so it will probably fail again. Read the error details below, or ask the person to choose another format.`
		: undefined;
}

export const taskTitle = ({ sourceFormat, targetFormat }: Task): string =>
	`${formatName(sourceFormat)} to ${formatName(targetFormat)}`;

export const taskState = ({ status, errorCode }: Task): string =>
	status === "failed" ? explainError(errorCode).what : TASK_WORDS[status].name;
