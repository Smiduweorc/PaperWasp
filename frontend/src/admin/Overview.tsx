import { Link } from "@tanstack/react-router";
import { may } from "../shared/session/departments";
import { useMe } from "../shared/session/session";
import { Cell } from "../shared/ui/Cell";
import { Page, Section } from "../shared/ui/Page";
import { RecordRow, Records } from "../shared/ui/Records";
import { Empty, Loaded } from "../shared/ui/States";
import { UsageGlance } from "../shared/usage/Usage";
import type { Matter } from "./attention/matter";
import { useMatters } from "./attention/useMatters";
import styles from "./Overview.module.css";
import { LatestFailures } from "./operation/LatestFailures";
import { Queues } from "./operation/QueuesPage";
import { mayOpen } from "./places";

function List({ matters }: { matters: Matter[] }) {
	if (matters.length === 0) return <Empty title="Nothing needs your attention" />;

	return (
		<Records label="Needs attention">
			{matters.map(({ key, cell, title, detail, isText }) => (
				<RecordRow
					key={key}
					mark={<Cell state={cell} />}
					title={title}
					detail={detail}
					hasArrow={!isText}
				/>
			))}
		</Records>
	);
}

/** What needs somebody now, then how things are. Each part only for those who may see it. */
export function Overview() {
	const me = useMe();
	const { matters, operation, query } = useMatters();
	const seesQueues = may(me, "operation.view_queues");

	return (
		<Page title="Overview">
			<div className="stack-wide">
				<div className={styles.top}>
					<Section title="Needs attention">
						<Loaded query={query} what="what needs attention">
							{() => <List matters={matters} />}
						</Loaded>
					</Section>
					{seesQueues && <LatestFailures />}
				</div>
				{operation.data && (
					<Section title="Queues">
						<Queues rows={operation.data.families} />
					</Section>
				)}
				{mayOpen(me, "/usage") && (
					<Section
						title="Last 7 days"
						action={
							<Link to="/usage" search={{ period: "7d" }}>
								Show all usage
							</Link>
						}
					>
						<UsageGlance />
					</Section>
				)}
			</div>
		</Page>
	);
}
