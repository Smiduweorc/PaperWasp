import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import type { inferOutput } from "@trpc/tanstack-react-query";
import { useState } from "react";
import { client, trpc } from "../../shared/api/client";
import { explainError } from "../../shared/errorCodes";
import { formatBytes, formatDuration } from "../../shared/format";
import { formatName } from "../../shared/formats";
import { may, mayHere } from "../../shared/session/departments";
import { useMe } from "../../shared/session/session";
import { ActionDialog } from "../../shared/ui/ActionDialog";
import { Button } from "../../shared/ui/Button";
import { Cell } from "../../shared/ui/Cell";
import { Fact, Facts } from "../../shared/ui/Facts";
import { Section } from "../../shared/ui/Page";
import { Detail } from "../../shared/ui/Split";
import { Loaded, Notice } from "../../shared/ui/States";
import { Time } from "../../shared/ui/Time";
import { DepartmentName, PersonName } from "../names";
import { mayOpen } from "../places";
import styles from "./ConversionPage.module.css";
import { TASK_WORDS, type Task, taskState, taskTitle, whyFailsAgain } from "./words";

type Attempt = inferOutput<typeof trpc.operation.taskHistory>[number];

const OUTCOMES: Record<string, string> = {
	completed: "Converted",
	failed: "Failed",
	lost: "The converter stopped answering",
	cancelled: "Stopped",
};

/** A rejected file has its own reason, the same one that the person was told. */
const outcomeOf = ({ outcome, errorCode }: Attempt): string => {
	if (outcome === null) return "Still running";
	if (outcome === "infected") return `Rejected. ${explainError("infected").what}`;
	if (outcome === "invalid")
		return `Rejected. ${explainError(errorCode ?? "invalid_input").what}`;

	return OUTCOMES[outcome] ?? outcome;
};

function Attempts({ id }: { id: string }) {
	const attempts = useQuery(trpc.operation.taskHistory.queryOptions({ id }));

	return (
		<Section title="Attempts">
			<Loaded query={attempts} what="the attempts">
				{(rows) =>
					rows.length === 0 ? (
						<p>No converter has started this file yet.</p>
					) : (
						<ol className={styles.attempts}>
							{rows.map((row) => (
								<li key={row.id}>
									<p>
										<strong>Attempt {row.attempt}:</strong> {outcomeOf(row)}
									</p>
									<p className="muted small">
										<Time at={row.startedAt} />
										{row.finishedAt &&
											`, took ${formatDuration(Date.parse(row.finishedAt) - Date.parse(row.startedAt))}`}
										, on {row.workerId}
									</p>
									{row.detail && <pre className={styles.words}>{row.detail}</pre>}
								</li>
							))}
						</ol>
					)
				}
			</Loaded>
		</Section>
	);
}

/** The server writes to the audit trail and to the owner before it gives out the link. */
function OpenFile({ id, which, onClose }: { id: string; which: string; onClose: () => void }) {
	const navigate = useNavigate();

	return (
		<ActionDialog
			title={`Open ${which}?`}
			action="Open file"
			asksReason
			run={(reason) => client.files.openOthers.mutate({ id, reason })}
			done={({ pending }) =>
				pending ? "Sent for approval. A second person has to approve it first." : undefined
			}
			onDone={(result) => {
				if (result.pending) {
					void navigate({ to: "/approvals/$id", params: { id: result.approvalId } });
				} else location.assign(result.url);
			}}
			onClose={onClose}
		>
			<p>The owner gets an email saying that their file was opened.</p>
		</ActionDialog>
	);
}

function Files({ task }: { task: Task }) {
	const me = useMe();
	const [open, setOpen] = useState<{ id: string; which: string } | null>(null);
	const files = [
		{ id: task.inputFileId, which: "the original" },
		...(task.resultFileId ? [{ id: task.resultFileId, which: "the result" }] : []),
	];
	const mayOpenFile = mayHere(me, "files.open_others", task.departmentId);
	const maySeeTrail = may(me, "audit.view_all");

	if (!mayOpenFile && !maySeeTrail) return null;

	return (
		<Section title="Files">
			<ul className={styles.files}>
				{files.map(({ id, which }) => (
					<li key={id} className="row">
						<span className="strong">
							{which === "the original" ? "Original" : "Result"}
						</span>
						{maySeeTrail && (
							<Link to="/audit" search={{ target: id }}>
								Who opened {which}
							</Link>
						)}
						{mayOpenFile && (
							<Button onClick={() => setOpen({ id, which })}>Open {which}</Button>
						)}
					</li>
				))}
			</ul>
			{open && <OpenFile {...open} onClose={() => setOpen(null)} />}
		</Section>
	);
}

function Starter({ startedBy }: Pick<Task, "startedBy">) {
	if (!startedBy) return "A deleted account";
	if (startedBy.isService) return `${startedBy.name} (service account)`;

	return <PersonName id={startedBy.id} name={startedBy.name} />;
}

function Opened({ task, failsAgain }: { task: Task; failsAgain: string | undefined }) {
	const me = useMe();
	const { status, errorCode, jobId, departmentId } = task;

	return (
		<>
			<div className="row">
				<Cell state={TASK_WORDS[status].cell} />
				<p role="status" className="strong">
					{taskState(task)}
				</p>
			</div>
			{status === "failed" && <p>The person was told: {explainError(errorCode).todo}</p>}
			{failsAgain && (
				<Notice tone="care">
					<p>{failsAgain}</p>
				</Notice>
			)}
			<Facts>
				<Fact name="Department">
					<DepartmentName id={departmentId} />
				</Fact>
				<Fact name="Size">
					{formatBytes(task.size)}, {formatName(task.sourceFormat)}
				</Fact>
				<Fact name="Started">
					<Time at={task.createdAt} />
				</Fact>
				{task.finishedAt && (
					<Fact name="Ended">
						<Time at={task.finishedAt} />
					</Fact>
				)}
				<Fact name="Same conversion">
					<Link to="/conversions" search={{ about: jobId }}>
						Show all its files
					</Link>
				</Fact>
				<Fact name="Started by">
					<Starter startedBy={task.startedBy} />
				</Fact>
				{mayOpen(me, "/audit") && may(me, "audit.view_all") && (
					<Fact name="History">
						<Link to="/audit" search={{ target: jobId }}>
							Show in the audit trail
						</Link>
					</Fact>
				)}
			</Facts>
			{may(me, "operation.view_errors") && <Attempts id={task.id} />}
			<Files task={task} />
		</>
	);
}

export function ConversionPage() {
	const { id } = useParams({ from: "/app/conversions/$id" });
	const me = useMe();
	const search = useSearch({ from: "/app/conversions" });
	const [isRetrying, setRetrying] = useState(false);
	const tasks = useQuery(trpc.operation.tasks.queryOptions({ id }, { refetchInterval: 10_000 }));
	const task = tasks.data?.find((one) => one.id === id);
	const attempts = useQuery({
		...trpc.operation.taskHistory.queryOptions({ id }),
		enabled: task?.status === "failed" && may(me, "operation.view_errors"),
	});
	const failsAgain =
		task?.status === "failed" ? whyFailsAgain(task.errorCode, attempts.data ?? []) : undefined;

	return (
		<Detail
			key={id}
			title={task ? taskTitle(task) : "Conversion"}
			back={
				<Link to="/conversions" search={search} state resetScroll={false}>
					All conversions
				</Link>
			}
			actions={
				task?.status === "failed" &&
				may(me, "operation.retry_tasks") && (
					<Button
						kind={failsAgain ? "plain" : "primary"}
						onClick={() => setRetrying(true)}
					>
						Retry
					</Button>
				)
			}
		>
			<Loaded query={tasks} what="the conversion">
				{(rows) =>
					task ? (
						<Opened task={task} failsAgain={failsAgain} />
					) : rows.length > 0 ? (
						<p>
							This number belongs to a conversion with several files.{" "}
							<Link to="/conversions" search={{ about: id }}>
								Show the files
							</Link>
						</p>
					) : (
						<p>
							This conversion does not exist. It may have been deleted from the
							history.
						</p>
					)
				}
			</Loaded>
			{isRetrying && (
				<ActionDialog
					title="Retry this conversion?"
					action="Retry"
					asksReason
					done="The conversion is waiting to start again."
					run={(reason) => client.operation.retry.mutate({ id, reason })}
					onClose={() => setRetrying(false)}
				>
					<p>It gets three new attempts.</p>
					{failsAgain && <p>{failsAgain}</p>}
				</ActionDialog>
			)}
		</Detail>
	);
}
