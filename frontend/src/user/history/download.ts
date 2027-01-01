import { client } from "../../shared/api/client";
import type { Task } from "./words";

/** Browsers drop a download that starts while the one before it is still being answered. */
const PAUSE_MS = 700;

export async function download(fileId: string): Promise<void> {
	const { url } = await client.files.download.mutate({ id: fileId });
	const link = document.createElement("a");
	// The storage answers with "attachment", so the page stays where it is.
	link.href = url;
	link.download = "";
	link.click();
}

/** One after the other. The links last only a minute, so each is asked for when needed. */
export async function downloadAll(
	fileIds: readonly string[],
	onProgress: (done: number) => void,
): Promise<void> {
	for (const [index, id] of fileIds.entries()) {
		await download(id);
		onProgress(index + 1);
		await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
	}
}

export const TASKS_PAGE = 100;

/** Every file of a conversion. It can hold a thousand, and the server gives 100 at a time. */
export async function allTasks(jobId: string): Promise<Task[]> {
	const all: Task[] = [];

	for (;;) {
		const cursor = all.at(-1)?.id;
		const tasks = await client.jobs.tasks.query({
			id: jobId,
			limit: TASKS_PAGE,
			...(cursor && { cursor }),
		});
		all.push(...tasks);
		if (tasks.length < TASKS_PAGE) return all;
	}
}
