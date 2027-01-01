import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { renewSession, trpc } from "../../shared/api/client";
import { csrfToken } from "../../shared/api/csrf";

const REOPEN_MS = 3_000;
/** Many files can finish in one second; the list is asked for at most this often. */
const LIST_PAUSE_MS = 1_000;
const FILE_EVENTS = ["task.completed", "task.failed"];

/** Follows a conversion while it runs. Queries that poll slowly stand in when this fails. */
export function useLiveJob(id: string, isActive: boolean): void {
	const queryClient = useQueryClient();

	useEffect(() => {
		if (!isActive) return;

		const jobKey = trpc.jobs.byId.queryKey({ id });
		let source: EventSource | undefined;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let listTimer: ReturnType<typeof setTimeout> | undefined;
		let isOver = false;

		const refreshList = () => {
			listTimer ??= setTimeout(() => {
				listTimer = undefined;
				void queryClient.invalidateQueries({ queryKey: trpc.jobs.tasks.queryKey() });
			}, LIST_PAUSE_MS);
		};
		const open = () => {
			const usedToken = csrfToken();
			source = new EventSource(`/api/v1/jobs/${id}/events`);
			source.addEventListener("job", (event) => {
				const job = JSON.parse(event.data);
				queryClient.setQueryData(jobKey, job);
				if (job.status !== "active") refreshList();
			});
			for (const name of FILE_EVENTS) source.addEventListener(name, refreshList);
			// It ends when the session has to be renewed. EventSource does not say why.
			source.onerror = () => {
				source?.close();
				timer = setTimeout(async () => {
					const renewed = await renewSession(usedToken).catch(() => true);
					if (renewed && !isOver) open();
				}, REOPEN_MS);
			};
		};
		open();

		return () => {
			isOver = true;
			source?.close();
			clearTimeout(timer);
			clearTimeout(listTimer);
			void queryClient.invalidateQueries({ queryKey: trpc.jobs.tasks.queryKey() });
		};
	}, [id, isActive, queryClient]);
}
