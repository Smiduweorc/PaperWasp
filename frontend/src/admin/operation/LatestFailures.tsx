import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { trpc } from "../../shared/api/client";
import { Cell } from "../../shared/ui/Cell";
import { Section } from "../../shared/ui/Page";
import { RecordRow, Records, recordLink } from "../../shared/ui/Records";
import { Loaded } from "../../shared/ui/States";
import { Time } from "../../shared/ui/Time";
import { TASK_WORDS, taskState, taskTitle } from "./words";

const SHOWN = 4;
const FAILED = { status: "failed" } as const;

export function LatestFailures() {
	const tasks = useQuery(
		trpc.operation.tasks.queryOptions({ ...FAILED, limit: SHOWN }, { refetchInterval: 15_000 }),
	);

	return (
		<Section
			title="Latest failures"
			action={
				<Link to="/conversions" search={FAILED}>
					Show all failures
				</Link>
			}
		>
			<Loaded query={tasks} what="the failures">
				{(rows) =>
					rows.length === 0 ? (
						<p className="muted">No conversion has failed.</p>
					) : (
						<Records label="Latest failures">
							{rows.map((task) => (
								<RecordRow
									key={task.id}
									mark={<Cell state={TASK_WORDS[task.status].cell} />}
									title={
										<Link
											to="/conversions/$id"
											params={{ id: task.id }}
											search={FAILED}
											className={recordLink}
										>
											{taskTitle(task)}
										</Link>
									}
									detail={taskState(task)}
									facts={
										<>
											<span>{task.department}</span>
											<Time at={task.createdAt} />
										</>
									}
								/>
							))}
						</Records>
					)
				}
			</Loaded>
		</Section>
	);
}
