import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import type { inferOutput } from "@trpc/tanstack-react-query";
import { useState } from "react";
import { client, trpc } from "../../shared/api/client";
import { count } from "../../shared/format";
import { ActionDialog } from "../../shared/ui/ActionDialog";
import { Button } from "../../shared/ui/Button";
import { Cell, type CellState } from "../../shared/ui/Cell";
import { ShownOnce } from "../../shared/ui/Copy";
import { Fact, Facts } from "../../shared/ui/Facts";
import { SelectField } from "../../shared/ui/Field";
import { pageLimit, pageSize, usePager, useSetSearch } from "../../shared/ui/listSearch";
import { Menu, MenuItem } from "../../shared/ui/Menu";
import { PagedRecords } from "../../shared/ui/PagedRecords";
import { RecordRow } from "../../shared/ui/Records";
import { Detail } from "../../shared/ui/Split";
import { Empty, Loaded, Problem } from "../../shared/ui/States";
import { Time } from "../../shared/ui/Time";
import { useAction } from "../../shared/useAction";
import { useDepartment } from "../department";
import { DELIVERY_STATES } from "../filters";
import { EditWebhook, EVENT_NAMES, type Webhook } from "./WebhookDialog";
import { webhookState } from "./WebhooksTab";

type Delivery = inferOutput<typeof trpc.webhooks.deliveries>[number];

const STATES: Record<Delivery["status"], { cell: CellState; name: string }> = {
	waiting: { cell: "waiting", name: "Waiting" },
	queued: { cell: "working", name: "Sending" },
	delivered: { cell: "done", name: "Delivered" },
	failed: { cell: "failed", name: "Failed" },
};

const eventName = (type: string) => EVENT_NAMES[type as keyof typeof EVENT_NAMES] ?? "Test message";

function Outcome({ delivery }: { delivery: Delivery }) {
	const { status, attempts, lastStatusCode, lastError, nextAttemptAt } = delivery;
	const tries = attempts > 1 ? ` after ${count(attempts, "attempt")}` : "";
	const answer = lastStatusCode ? `, the receiver answered ${lastStatusCode}` : "";

	return (
		<>
			{STATES[status].name}
			{tries}
			{answer || (lastError && `, ${lastError}`)}
			{status === "waiting" && attempts > 0 && nextAttemptAt && (
				<>
					, next attempt <Time at={nextAttemptAt} />
				</>
			)}
		</>
	);
}

function DeliveryRow({ id, delivery }: { id: string; delivery: Delivery }) {
	const again = useAction(client.webhooks.redeliver.mutate, {
		done: "Sending the message again.",
	});

	return (
		<RecordRow
			mark={<Cell state={STATES[delivery.status].cell} />}
			title={
				delivery.jobId ? (
					<Link to="/history/$id" params={{ id: delivery.jobId }} search={{}}>
						{eventName(delivery.eventType)}
					</Link>
				) : (
					eventName(delivery.eventType)
				)
			}
			detail={
				<>
					<Outcome delivery={delivery} />
					<Problem error={again.error} />
				</>
			}
			facts={<Time at={delivery.createdAt} />}
			actions={
				(delivery.status === "failed" || delivery.status === "delivered") && (
					<Button
						busy={again.isPending}
						onClick={() => again.mutate({ id, deliveryId: delivery.id })}
					>
						Send again
					</Button>
				)
			}
		/>
	);
}

function Deliveries({ id }: { id: string }) {
	const { status, after } = useSearch({ from: "/app/department/webhooks/$id" });
	const setSearch = useSetSearch();
	const deliveries = useQuery(
		trpc.webhooks.deliveries.queryOptions(
			{
				id,
				limit: pageLimit(pageSize()),
				...(status && { status }),
				...(after && { cursor: after }),
			},
			{ refetchInterval: 10_000 },
		),
	);
	const pages = usePager(deliveries.data ?? [], after);

	return (
		<div className="stack">
			<SelectField
				label="Messages"
				value={status ?? ""}
				onChange={({ target }) => setSearch({ status: target.value || undefined })}
			>
				<option value="">All</option>
				{DELIVERY_STATES.map((state) => (
					<option key={state} value={state}>
						{STATES[state].name}
					</option>
				))}
			</SelectField>
			<PagedRecords
				query={deliveries}
				pages={pages}
				what="the messages"
				rows="messages"
				label="Messages, newest first"
				empty={<Empty title={status ? "No messages match" : "No messages sent yet"} />}
			>
				{(delivery) => <DeliveryRow key={delivery.id} id={id} delivery={delivery} />}
			</PagedRecords>
		</div>
	);
}

type Open = "edit" | "secret" | "disable" | "delete" | null;

function Dialogs({
	webhook,
	open,
	onClose,
	onSecret,
}: {
	webhook: Webhook;
	open: Open;
	onClose: () => void;
	onSecret: (secret: string) => void;
}) {
	const { id, name } = webhook;
	const navigate = useNavigate();

	if (open === "edit") return <EditWebhook webhook={webhook} onClose={onClose} />;
	if (open === "secret") {
		return (
			<ActionDialog
				title="Create a new signing secret?"
				action="Create new secret"
				isDangerous
				run={() => client.webhooks.rotateSecret.mutate({ id })}
				onDone={({ secret }) => onSecret(secret)}
				onClose={onClose}
			>
				<p>
					Messages are signed with the new secret from now on. Enter it in the receiving
					system, or its checks will fail.
				</p>
			</ActionDialog>
		);
	}
	if (open === "disable") {
		return (
			<ActionDialog
				title={`Turn ${name} off?`}
				action="Turn off"
				isDangerous
				run={() => client.webhooks.disable.mutate({ id })}
				onClose={onClose}
			>
				<p>Messages for conversions that end while it is off are never sent.</p>
			</ActionDialog>
		);
	}
	if (open === "delete") {
		return (
			<ActionDialog
				title={`Delete ${name}?`}
				action="Delete webhook"
				isDangerous
				done="Webhook deleted."
				run={() => client.webhooks.delete.mutate({ id })}
				onDone={() =>
					navigate({
						to: "/department/webhooks",
						search: ({ department }) => ({ department }),
					})
				}
				onClose={onClose}
			>
				<p>Its message history is deleted too. This cannot be undone.</p>
			</ActionDialog>
		);
	}

	return null;
}

function Opened({ webhook }: { webhook: Webhook }) {
	const [open, setOpen] = useState<Open>(null);
	const [secret, setSecret] = useState<string>();
	const test = useAction(client.webhooks.sendTest.mutate, {
		done: "A test message is on its way.",
	});
	const enable = useAction(client.webhooks.enable.mutate, { done: "Turned on." });
	const { id, kind, host, events, includeFileNames, disabledAt } = webhook;

	return (
		<>
			<div className="row">
				{disabledAt ? (
					<Button
						kind="primary"
						busy={enable.isPending}
						onClick={() => enable.mutate({ id })}
					>
						Turn on
					</Button>
				) : (
					<Button busy={test.isPending} onClick={() => test.mutate({ id })}>
						Send a test
					</Button>
				)}
				<Button onClick={() => setOpen("edit")}>Edit</Button>
				<Menu label="More for this webhook">
					{kind === "webhook" && (
						<MenuItem onClick={() => setOpen("secret")}>New signing secret</MenuItem>
					)}
					{!disabledAt && (
						<MenuItem onClick={() => setOpen("disable")}>Turn off</MenuItem>
					)}
					<MenuItem danger onClick={() => setOpen("delete")}>
						Delete
					</MenuItem>
				</Menu>
			</div>
			<Problem error={test.error ?? enable.error} />
			{secret && <ShownOnce what="the signing secret" text={secret} />}
			<Facts>
				<Fact name="State">{webhookState(webhook).text}</Fact>
				<Fact name="Sends to">{kind === "discord" ? "A Discord channel" : host}</Fact>
				<Fact name="When">{events.map(eventName).join(", ")}</Fact>
				<Fact name="File names">{includeFileNames ? "Included" : "Left out"}</Fact>
			</Facts>
			<Deliveries id={id} />
			<Dialogs
				webhook={webhook}
				open={open}
				onClose={() => setOpen(null)}
				onSecret={setSecret}
			/>
		</>
	);
}

export function WebhookPage() {
	const { id } = useParams({ from: "/app/department/webhooks/$id" });
	const departmentId = useDepartment() ?? "";
	const webhooks = useQuery(trpc.webhooks.list.queryOptions({ departmentId }));
	const webhook = webhooks.data?.find((one) => one.id === id);

	return (
		<Detail
			key={id}
			title={webhook?.name ?? "Webhook"}
			back={
				<Link
					to="/department/webhooks"
					search={({ department }) => ({ department })}
					resetScroll={false}
				>
					All webhooks
				</Link>
			}
		>
			<Loaded query={webhooks} what="the webhook">
				{() =>
					webhook ? (
						<Opened webhook={webhook} />
					) : (
						<p>This webhook does not exist. It may have been deleted.</p>
					)
				}
			</Loaded>
		</Detail>
	);
}
