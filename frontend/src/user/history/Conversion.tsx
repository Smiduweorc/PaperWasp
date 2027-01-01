import { useMutation, useQuery } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { trpc } from "../../shared/api/client";
import { explainError } from "../../shared/errorCodes";
import { count, formatRemaining } from "../../shared/format";
import { formatName } from "../../shared/formats";
import { useMe } from "../../shared/session/session";
import { Button } from "../../shared/ui/Button";
import { Cell } from "../../shared/ui/Cell";
import { Comb } from "../../shared/ui/Comb";
import { CombProgress } from "../../shared/ui/CombProgress";
import { useOffsetPager } from "../../shared/ui/listSearch";
import { Pager } from "../../shared/ui/Pager";
import { RecordRow, Records } from "../../shared/ui/Records";
import { Loaded, Problem } from "../../shared/ui/States";
import { Time } from "../../shared/ui/Time";
import { Wasp } from "../../shared/ui/Wasp";
import { ConvertAgain } from "./ConvertAgain";
import { allTasks, download, downloadAll, TASKS_PAGE } from "./download";
import { inOrder } from "./order";
import { StopConversion } from "./StopConversion";
import { useLiveJob } from "./useLiveJob";
import { useSteadyOrder } from "./useSteadyOrder";
import { describeJob, type Job, jobCell, starterName, type Task, taskCell } from "./words";

/** The percentages of running files are only in the list, so it is asked for again. */
const LIST_REFRESH_MS = 3_000;
const JOB_REFRESH_MS = 15_000;

function TaskState({ task }: { task: Task }) {
	const { status, progress, errorCode, inputName, targetFormat } = task;

	if (status === "failed") {
		const { what, todo } = explainError(errorCode);

		return (
			<>
				{what}. {todo}
			</>
		);
	}
	if (status === "running") {
		return <CombProgress label={`Conversion of ${inputName}`} percent={progress} />;
	}
	if (status === "cancelled") return <>Stopped</>;
	if (status === "completed") return <>Converted to {formatName(targetFormat)}</>;

	return <>Waiting</>;
}

function TaskRow({ task, mayDownload }: { task: Task; mayDownload: boolean }) {
	const get = useMutation({ mutationFn: download });
	const { resultFileId, inputName } = task;

	return (
		<RecordRow
			mark={<Cell state={taskCell(task)} />}
			title={inputName}
			detail={
				<>
					<TaskState task={task} />
					<Problem error={get.error} />
				</>
			}
			actions={
				mayDownload &&
				resultFileId && (
					<Button
						busy={get.isPending}
						aria-label={`Download ${inputName} as ${formatName(task.targetFormat)}`}
						onClick={() => get.mutate(resultFileId)}
					>
						Download
					</Button>
				)
			}
		/>
	);
}

/** "Download both files", or while it still runs "Download the 12 finished files". */
function downloadLabel({ status, completedCount }: Job): string {
	if (status === "active") return `Download the ${count(completedCount, "finished file")}`;

	return completedCount === 2 ? "Download both files" : `Download all ${completedCount} files`;
}

function DownloadAll({ job }: { job: Job }) {
	const [progress, setProgress] = useState({ done: 0, total: 0 });
	const all = useMutation({
		mutationFn: async () => {
			const files = (await allTasks(job.id)).flatMap(
				({ resultFileId }) => resultFileId ?? [],
			);
			setProgress({ done: 0, total: files.length });
			await downloadAll(files, (done) => setProgress({ done, total: files.length }));
		},
	});

	return (
		<>
			<Button
				kind={job.status === "active" ? "plain" : "primary"}
				busy={all.isPending}
				onClick={() => all.mutate()}
			>
				{all.isPending && progress.total > 0
					? `Downloading ${progress.done} of ${progress.total}`
					: downloadLabel(job)}
			</Button>
			<Problem error={all.error} />
		</>
	);
}

function Kept({ job }: { job: Job }) {
	if (!job.finishedAt || job.completedCount === 0) return null;

	const until = new Date(Date.parse(job.finishedAt) + job.keepHours * 60 * 60_000).toISOString();
	const isGone = Date.parse(until) <= Date.now();

	return (
		<p className="muted">
			{isGone ? "The converted files were deleted" : "The converted files are kept until"}{" "}
			<Time at={until} />
			{!isGone && ` (${formatRemaining(until)})`}.
		</p>
	);
}

function TaskList({ tasks, mayDownload }: { tasks: readonly Task[]; mayDownload: boolean }) {
	const { files: offset = 0 } = useSearch({ strict: false }) as { files?: number };
	const box = useRef<HTMLDivElement>(null);
	const pages = useOffsetPager(useSteadyOrder(box, inOrder(tasks)), offset, "files");

	return (
		<div ref={box}>
			<Records label="Files in this conversion">
				{pages.shown.map((task) => (
					<TaskRow key={task.id} task={task} mayDownload={mayDownload} />
				))}
			</Records>
			<Pager pages={pages} what="files" />
		</div>
	);
}

/** All files at once, so that they can be put in order. More files are asked for less often. */
function Tasks({ job, mayDownload }: { job: Job; mayDownload: boolean }) {
	const tasks = useQuery({
		queryKey: [...trpc.jobs.tasks.queryKey(), "all", job.id],
		queryFn: () => allTasks(job.id),
		refetchInterval:
			job.status === "active" && LIST_REFRESH_MS * Math.ceil(job.taskCount / TASKS_PAGE),
	});

	return (
		<Loaded query={tasks} what="the files">
			{(rows) => <TaskList tasks={rows} mayDownload={mayDownload} />}
		</Loaded>
	);
}

interface BatchProps {
	job: Job;
	/** It finished while the page was open. */
	hasJustFinished: boolean;
	mayPraise: boolean;
}

/** The comb of a conversion with several files. */
function Batch({ job, hasJustFinished, mayPraise }: BatchProps) {
	const { taskCount, completedCount } = job;

	return (
		<>
			<Comb
				label={describeJob(job)}
				isRunning={job.status === "active"}
				hasJustFinished={hasJustFinished}
				counts={{
					total: taskCount,
					done: completedCount,
					failed: job.failedCount,
					stopped: job.cancelledCount,
				}}
			/>
			{mayPraise && completedCount === taskCount && (
				<Wasp line={`all ${taskCount} done. tidy.`} />
			)}
		</>
	);
}

function Stopped({ job: { stoppedBy, stopReason } }: { job: Job }) {
	const me = useMe();
	if (!stoppedBy) return null;

	return (
		<p>
			Stopped by {stoppedBy.id === me.id ? "you" : stoppedBy.name}
			{stopReason && `. Reason: ${stopReason}`}
		</p>
	);
}

function Opened({ job, isNew }: { job: Job; isNew: boolean }) {
	const me = useMe();
	const isMine = job.createdById === me.id;
	const isActive = job.status === "active";
	const [wasActive, setWasActive] = useState(isActive);
	if (isActive && !wasActive) setWasActive(true);
	const hasJustFinished = wasActive && !isActive;

	return (
		<div className="stack">
			<div className="row">
				<Cell state={jobCell(job)} />
				<p role="status" className="strong">
					{describeJob(job)}
				</p>
				<StopConversion job={job} />
			</div>
			{!isMine && <p>Started by {starterName(job, me)}</p>}
			<Stopped job={job} />
			<ConvertAgain job={job} />
			{job.taskCount > 1 && (
				<Batch
					job={job}
					hasJustFinished={hasJustFinished}
					mayPraise={isNew || hasJustFinished}
				/>
			)}
			{isMine && job.completedCount > (isActive ? 0 : 1) && job.taskCount > 1 && (
				<div className="row">
					<DownloadAll job={job} />
				</div>
			)}
			<Tasks job={job} mayDownload={isMine} />
			<Kept job={job} />
		</div>
	);
}

/** One conversion, live while it runs. `isNew` on the Convert page, not in the history. */
export function Conversion({ id, isNew = false }: { id: string; isNew?: boolean }) {
	const query = useQuery(
		trpc.jobs.byId.queryOptions(
			{ id },
			{
				refetchInterval: ({ state }) => state.data?.status === "active" && JOB_REFRESH_MS,
			},
		),
	);
	useLiveJob(id, query.data?.status === "active");

	return (
		<Loaded query={query} what="the conversion" isPage>
			{(job) => <Opened job={job} isNew={isNew} />}
		</Loaded>
	);
}
