import type { inferInput, inferOutput } from "@trpc/tanstack-react-query";
import { type FormEvent, useState } from "react";
import { client, type trpc } from "../../shared/api/client";
import { Button } from "../../shared/ui/Button";
import { ShownOnce } from "../../shared/ui/Copy";
import { Dialog, DialogActions } from "../../shared/ui/Dialog";
import { Check, Group, TextField } from "../../shared/ui/Field";
import { Problem } from "../../shared/ui/States";
import { useAction } from "../../shared/useAction";

export type Webhook = inferOutput<typeof trpc.webhooks.list>[number];
type EventName = inferInput<typeof trpc.webhooks.create>["events"][number];

export const EVENT_NAMES: Record<EventName, string> = {
	"job.completed": "A conversion is finished",
	"job.failed": "A conversion ended with failed files",
	"job.cancelled": "A conversion was stopped",
	"task.completed": "One file was converted",
	"task.failed": "One file could not be converted",
};
const EVENTS = Object.keys(EVENT_NAMES) as EventName[];
const USUAL: EventName[] = ["job.completed", "job.failed"];

function readForm(event: FormEvent<HTMLFormElement>) {
	event.preventDefault();
	const data = new FormData(event.currentTarget);

	return {
		name: String(data.get("name")).trim(),
		url: String(data.get("url")).trim(),
		events: data.getAll("events") as EventName[],
		includeFileNames: data.has("includeFileNames"),
	};
}

function Fields({ kind, webhook }: { kind: "webhook" | "discord"; webhook?: Webhook }) {
	const events = (webhook?.events ?? USUAL) as string[];

	return (
		<>
			<TextField
				label="Name"
				name="name"
				required
				maxLength={100}
				defaultValue={webhook?.name}
			/>
			<TextField
				label={
					webhook
						? "New address"
						: kind === "discord"
							? "Discord webhook address"
							: "Address"
				}
				hint={
					webhook
						? `The current address is at ${webhook.host}. Leave this empty to keep it.`
						: kind === "discord"
							? "In Discord: channel settings, Integrations, Webhooks, Copy Webhook URL."
							: "Starts with https://"
				}
				name="url"
				type="url"
				pattern="https://.*"
				title="An address that starts with https://"
				autoComplete="off"
				required={!webhook}
				maxLength={2000}
			/>
			<Group legend="Send a message when">
				{EVENTS.map((name) => (
					<Check
						key={name}
						name="events"
						value={name}
						label={EVENT_NAMES[name]}
						defaultChecked={events.includes(name)}
					/>
				))}
			</Group>
			<Check
				name="includeFileNames"
				label="Include file names"
				hint="File names are sent outside PaperWasp and can contain names of people."
				defaultChecked={webhook?.includeFileNames ?? false}
			/>
		</>
	);
}

export function NewWebhook({
	departmentId,
	onClose,
}: {
	departmentId: string;
	onClose: () => void;
}) {
	const [kind, setKind] = useState<"webhook" | "discord">("webhook");
	const create = useAction(client.webhooks.create.mutate, {
		onDone: ({ secret }) => {
			if (!secret) onClose();
		},
	});

	return (
		<Dialog title="New webhook" onClose={onClose}>
			{create.data?.secret ? (
				<>
					<p>
						The receiving system uses this secret to check that messages come from
						PaperWasp.
					</p>
					<ShownOnce what="the signing secret" text={create.data.secret} />
					<DialogActions>
						<Button onClick={onClose}>Done</Button>
					</DialogActions>
				</>
			) : (
				<form
					className="stack"
					onSubmit={(event) => create.mutate({ departmentId, kind, ...readForm(event) })}
				>
					<Group legend="Send to">
						<Check
							type="radio"
							name="kind"
							label="Another system"
							checked={kind === "webhook"}
							onChange={() => setKind("webhook")}
						/>
						<Check
							type="radio"
							name="kind"
							label="A Discord channel"
							checked={kind === "discord"}
							onChange={() => setKind("discord")}
						/>
					</Group>
					<Fields kind={kind} />
					<Problem error={create.error} />
					<DialogActions>
						<Button kind="primary" type="submit" busy={create.isPending}>
							Create webhook
						</Button>
						<Button onClick={onClose}>Cancel</Button>
					</DialogActions>
				</form>
			)}
		</Dialog>
	);
}

export function EditWebhook({ webhook, onClose }: { webhook: Webhook; onClose: () => void }) {
	const save = useAction(client.webhooks.update.mutate, {
		done: "Webhook saved.",
		onDone: onClose,
	});

	return (
		<Dialog title={`Edit ${webhook.name}`} onClose={onClose}>
			<form
				className="stack"
				onSubmit={(event) => {
					const { url, ...changes } = readForm(event);
					save.mutate({ id: webhook.id, ...changes, ...(url && { url }) });
				}}
			>
				<Fields kind={webhook.kind} webhook={webhook} />
				<Problem error={save.error} />
				<DialogActions>
					<Button kind="primary" type="submit" busy={save.isPending}>
						Save webhook
					</Button>
					<Button onClick={onClose}>Cancel</Button>
				</DialogActions>
			</form>
		</Dialog>
	);
}
