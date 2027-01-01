import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useMatchRoute } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { trpc } from "../../shared/api/client";
import { Button } from "../../shared/ui/Button";
import { Cell, type CellState } from "../../shared/ui/Cell";
import { RecordRow, Records, recordLink } from "../../shared/ui/Records";
import { Split } from "../../shared/ui/Split";
import { Empty, Loaded } from "../../shared/ui/States";
import { Time } from "../../shared/ui/Time";
import { Tab } from "./DepartmentPage";
import { NewWebhook, type Webhook } from "./WebhookDialog";

/** What the server records when somebody turned it off here, which says nothing new. */
const BY_HAND = "Switched off by a person.";

export function webhookState(webhook: Webhook): { cell: CellState; text: ReactNode } {
	const { disabledAt, disabledReason, failingSince, lastResult } = webhook;

	if (disabledAt) {
		return {
			cell: "stopped",
			text: (
				<>
					Off since <Time at={disabledAt} />
					{disabledReason && disabledReason !== BY_HAND && `: ${disabledReason}`}
				</>
			),
		};
	}
	if (failingSince)
		return {
			cell: "failed",
			text: (
				<>
					Failing since <Time at={failingSince} />
				</>
			),
		};

	if (lastResult === "failed") return { cell: "failed", text: "Last message failed" };
	if (lastResult === null) return { cell: "waiting", text: "Not tested yet" };

	return { cell: "done", text: "Working" };
}

function List({ departmentId }: { departmentId: string }) {
	const [isNew, setNew] = useState(false);
	const webhooks = useQuery(trpc.webhooks.list.queryOptions({ departmentId }));

	return (
		<div className="stack">
			<div>
				<Button kind="primary" onClick={() => setNew(true)}>
					New webhook
				</Button>
			</div>
			<Loaded query={webhooks} what="the webhooks">
				{(rows) =>
					rows.length === 0 ? (
						<Empty title="No webhooks yet">
							<p>
								Webhooks send a message to another system or a Discord channel when
								a conversion ends.
							</p>
						</Empty>
					) : (
						<Records label="Webhooks">
							{rows.map((webhook) => {
								const { cell, text } = webhookState(webhook);

								return (
									<RecordRow
										key={webhook.id}
										mark={<Cell state={cell} />}
										title={
											<Link
												to="/department/webhooks/$id"
												params={{ id: webhook.id }}
												search={({ department }) => ({ department })}
												resetScroll={false}
												className={recordLink}
											>
												{webhook.name}
											</Link>
										}
										detail={text}
										facts={
											webhook.kind === "discord" ? "Discord" : webhook.host
										}
									/>
								);
							})}
						</Records>
					)
				}
			</Loaded>
			{isNew && <NewWebhook departmentId={departmentId} onClose={() => setNew(false)} />}
		</div>
	);
}

export function WebhooksTab() {
	const isOpen = useMatchRoute()({ to: "/department/webhooks/$id" }) !== false;

	return (
		<Tab needs="department.webhooks">
			{(departmentId) => (
				<Split list={<List departmentId={departmentId} />} detail={isOpen && <Outlet />} />
			)}
		</Tab>
	);
}
