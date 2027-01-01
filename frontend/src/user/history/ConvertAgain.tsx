import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { client, trpc } from "../../shared/api/client";
import { mayHere } from "../../shared/session/departments";
import { useMe } from "../../shared/session/session";
import { Button } from "../../shared/ui/Button";
import { Problem } from "../../shared/ui/States";
import { useAction } from "../../shared/useAction";
import { allTasks } from "./download";
import { type Job, originalsAreStored } from "./words";

/** The stopped files with their choices, as a new conversion. */
async function convertAgain(job: Job, idempotencyKey: string) {
	const stopped = (await allTasks(job.id)).filter(({ status }) => status === "cancelled");

	return client.jobs.create.mutate({
		departmentId: job.departmentId,
		idempotencyKey,
		keepHours: job.keepHours,
		tasks: stopped.map(({ inputFileId, targetFormat, options }) => ({
			fileId: inputFileId,
			to: targetFormat as never,
			options: options as Record<string, never>,
		})),
	});
}

export function ConvertAgain({ job }: { job: Job }) {
	const me = useMe();
	const navigate = useNavigate();
	const [idempotencyKey] = useState(() => crypto.randomUUID());
	const { departmentId, createdById, status, cancelledCount, taskCount } = job;
	const isMine = createdById === me.id && status !== "active" && cancelledCount > 0;
	const settings = useQuery({
		...trpc.settings.get.queryOptions({ departmentId }),
		enabled: isMine,
	});
	const again = useAction(() => convertAgain(job, idempotencyKey), {
		onDone: ({ id }) => navigate({ to: "/convert", search: { conversion: id } }),
	});
	const keepHours = settings.data?.effective.inputKeepHours;

	if (!isMine || keepHours === undefined || !mayHere(me, "files.convert", departmentId))
		return null;
	if (!originalsAreStored(job, keepHours))
		return <p className="muted">The originals were deleted. Upload them to convert again.</p>;

	return (
		<div className="stack-tight">
			<div className="row">
				<Button
					kind="primary"
					busy={again.isPending}
					onClick={() => again.mutate(undefined)}
				>
					{cancelledCount === taskCount
						? "Convert again"
						: "Convert the stopped files again"}
				</Button>
			</div>
			<Problem error={again.error} />
		</div>
	);
}
