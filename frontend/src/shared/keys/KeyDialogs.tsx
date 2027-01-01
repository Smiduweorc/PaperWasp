import { DEPARTMENT_PERMISSIONS, type DepartmentPermission } from "@paperwasp/backend/permissions";
import type { inferOutput } from "@trpc/tanstack-react-query";
import { type FormEvent, useState } from "react";
import { client, type trpc } from "../api/client";
import { formatDay } from "../format";
import { PERMISSION_TEXT } from "../permissions";
import { Button } from "../ui/Button";
import { DepartmentId, ShownOnce } from "../ui/Copy";
import { Dialog, DialogActions } from "../ui/Dialog";
import { Check, Group, SelectField, TextArea, TextField } from "../ui/Field";
import { Problem } from "../ui/States";
import { isPending, useAction } from "../useAction";
import { NOT_FOR_KEYS, readRanges } from "./ranges";

export type ApiKey = inferOutput<typeof trpc.apiKeys.list>[number];
export interface KeySettings {
	name: string;
	permissions: DepartmentPermission[];
	allowedRanges: string[];
}

const DAYS = [7, 30, 60, 90];

const DAY_MS = 24 * 60 * 60_000;

function DaysSelect() {
	const [chosen, setChosen] = useState(30);
	const end = formatDay(new Date(Date.now() + chosen * DAY_MS));

	return (
		<SelectField
			label="Expires after"
			hint={`The key stops working on ${end}. Replace it before that day.`}
			name="days"
			value={chosen}
			onChange={({ target }) => setChosen(Number(target.value))}
		>
			{DAYS.map((days) => (
				<option key={days} value={days}>
					{days} days
				</option>
			))}
		</SelectField>
	);
}

interface FieldsProps {
	offered: readonly DepartmentPermission[];
	start: KeySettings;
}

function KeyFields({ offered, start }: FieldsProps) {
	return (
		<>
			<TextField
				label="Name"
				hint="The program or device that uses it, such as Scanner in room 12."
				name="name"
				required
				maxLength={100}
				defaultValue={start.name}
			/>
			<Group legend="Permissions">
				{offered.map((permission) => (
					<Check
						key={permission}
						name="permissions"
						value={permission}
						label={PERMISSION_TEXT[permission].name}
						hint={PERMISSION_TEXT[permission].about}
						defaultChecked={start.permissions.includes(permission)}
					/>
				))}
			</Group>
			<details open={start.allowedRanges.length > 0}>
				<summary>Limit to certain IP addresses</summary>
				<TextArea
					label="IP address ranges"
					hint="One per line, such as 10.1.0.0/16. Leave this empty to allow any address."
					name="allowedRanges"
					className="mono"
					defaultValue={start.allowedRanges.join("\n")}
				/>
			</details>
		</>
	);
}

function readForm(event: FormEvent<HTMLFormElement>): KeySettings & { days: number } {
	event.preventDefault();
	const data = new FormData(event.currentTarget);

	return {
		name: String(data.get("name")).trim(),
		permissions: data.getAll("permissions") as DepartmentPermission[],
		allowedRanges: readRanges(String(data.get("allowedRanges"))),
		days: Number(data.get("days")),
	};
}

export const forKeys = (held: readonly string[]): DepartmentPermission[] =>
	DEPARTMENT_PERMISSIONS.filter(
		(permission) => held.includes(permission) && !NOT_FOR_KEYS.includes(permission),
	);

/** The key, or the request that a second person has to approve first. */
type NewKey = { key: string } | { approvalId: string };

interface NewKeyProps {
	/** What the person who makes it holds, which is the most it can get. */
	held: readonly string[];
	departmentId: string;
	create: (settings: KeySettings & { days: number }) => Promise<NewKey>;
	onClose: () => void;
}

export function NewKeyDialog({ held, departmentId, create, onClose }: NewKeyProps) {
	const make = useAction(create);
	const offered = forKeys(held);

	return (
		<Dialog title="New API key" onClose={onClose}>
			{make.data ? (
				<Shown made={make.data} departmentId={departmentId} onClose={onClose} />
			) : (
				<form className="stack" onSubmit={(event) => make.mutate(readForm(event))}>
					<KeyFields
						offered={offered}
						start={{
							name: "",
							permissions: offered.filter((one) => one === "files.convert"),
							allowedRanges: [],
						}}
					/>
					<DaysSelect />
					<Problem error={make.error} />
					<DialogActions>
						<Button kind="primary" type="submit" busy={make.isPending}>
							Create key
						</Button>
						<Button onClick={onClose}>Cancel</Button>
					</DialogActions>
				</form>
			)}
		</Dialog>
	);
}

interface ShownProps {
	made: NewKey;
	departmentId: string;
	onClose: () => void;
}

function Shown({ made, departmentId, onClose }: ShownProps) {
	if (isPending(made)) {
		return (
			<>
				<p role="status" className="strong">
					Sent for approval
				</p>
				<p>
					A key opens all files of this service account, so a second person has to approve
					it. After that you have one hour to create the key here.
				</p>
				<DialogActions>
					<Button onClick={onClose}>Close</Button>
				</DialogActions>
			</>
		);
	}

	return (
		<>
			<ShownOnce what="the key" text={made.key} />
			<DepartmentId id={departmentId} />
			<div>
				<p>To test the key, ask for its account:</p>
				<p className="mono break">
					curl -H "Authorization: Bearer YOUR_KEY" {location.origin}/api/v1/account
				</p>
			</div>
			<DialogActions>
				<Button onClick={onClose}>Done</Button>
			</DialogActions>
		</>
	);
}

/** `offered` for somebody else's key is what it has: permissions can only be taken away. */
export function EditKeyDialog({
	apiKey,
	offered,
	onClose,
}: {
	apiKey: ApiKey;
	offered: readonly DepartmentPermission[];
	onClose: () => void;
}) {
	const save = useAction(client.apiKeys.update.mutate, { done: "Key saved.", onDone: onClose });

	return (
		<Dialog title={`Edit ${apiKey.name}`} onClose={onClose}>
			<form
				className="stack"
				onSubmit={(event) => {
					const { days: _days, ...settings } = readForm(event);
					save.mutate({ keyId: apiKey.id, ...settings });
				}}
			>
				<KeyFields offered={offered} start={apiKey as KeySettings} />
				<Problem error={save.error} />
				<DialogActions>
					<Button kind="primary" type="submit" busy={save.isPending}>
						Save key
					</Button>
					<Button onClick={onClose}>Cancel</Button>
				</DialogActions>
			</form>
		</Dialog>
	);
}

export function ReplaceKeyDialog({ apiKey, onClose }: { apiKey: ApiKey; onClose: () => void }) {
	const [made, setMade] = useState<NewKey>();
	const replace = useAction(client.apiKeys.regenerate.mutate, { onDone: setMade });

	return (
		<Dialog title={`Replace ${apiKey.name}?`} onClose={onClose}>
			{made ? (
				<Shown made={made} departmentId={apiKey.departmentId} onClose={onClose} />
			) : (
				<form
					className="stack"
					onSubmit={(event) => {
						event.preventDefault();
						const days = Number(new FormData(event.currentTarget).get("days"));
						replace.mutate({ keyId: apiKey.id, days });
					}}
				>
					<p>
						The old key stops working at once. Every program that uses it needs the new
						key. The name and permissions stay the same.
					</p>
					<DaysSelect />
					<Problem error={replace.error} />
					<DialogActions>
						<Button kind="danger" type="submit" busy={replace.isPending}>
							Replace key
						</Button>
						<Button onClick={onClose}>Cancel</Button>
					</DialogActions>
				</form>
			)}
		</Dialog>
	);
}
