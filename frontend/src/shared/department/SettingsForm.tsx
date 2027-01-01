import { useQuery } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { client, trpc } from "../api/client";
import { count } from "../format";
import { formatName } from "../formats";
import { may, mayHere } from "../session/departments";
import { useMe } from "../session/session";
import { ActionDialog } from "../ui/ActionDialog";
import { Button } from "../ui/Button";
import { Check, Group, SelectField, TextField } from "../ui/Field";
import { Section } from "../ui/Page";
import { SaveBar } from "../ui/SaveBar";
import { Loaded, Notice } from "../ui/States";
import { isPending } from "../useAction";
import { useWaiting, WaitingNotice } from "../waiting";
import styles from "./SettingsForm.module.css";
import {
	allFormats,
	describeChange,
	describeSetting,
	FIELDS,
	fromField,
	SETTING_GROUPS,
	type SettingKey,
	type Settings,
	type SettingValues,
	settingAnchor,
	toField,
	UNITS,
} from "./settingFields";

/** `null` stands for "go back to the inherited value". */
type Edits = { [K in SettingKey]?: { value: Settings[K] } | null };

interface FieldProps {
	id: SettingKey;
	value: Settings[SettingKey];
	isLocked: boolean;
	onChange: (value: Settings[SettingKey]) => void;
}

function Formats({ id, value, isLocked, onChange }: FieldProps) {
	const all = allFormats(id);
	const chosen = value as readonly string[] | null;
	const change = (next: string[] | null) => onChange(next as Settings[SettingKey]);

	return (
		<fieldset disabled={isLocked}>
			<Group legend={FIELDS[id].name}>
				<Check
					label="All formats"
					hint="Includes formats that are added later."
					checked={chosen === null}
					onChange={({ target }) => change(target.checked ? null : [...all])}
				/>
				{chosen && (
					<div className={styles.formats}>
						{all.map((format) => (
							<Check
								key={format}
								label={formatName(format)}
								checked={chosen.includes(format)}
								onChange={({ target }) =>
									change(
										target.checked
											? [...chosen, format]
											: chosen.filter((one) => one !== format),
									)
								}
							/>
						))}
					</div>
				)}
			</Group>
		</fieldset>
	);
}

function SettingField({ id, value, isLocked, onChange }: FieldProps) {
	const { name, about, kind, min, max, choices } = FIELDS[id];

	if (kind === "formats")
		return <Formats id={id} value={value} isLocked={isLocked} onChange={onChange} />;
	if (kind === "switch") {
		return (
			<Check
				label={name}
				hint={about}
				disabled={isLocked}
				checked={value === "auto" || value === true}
				onChange={({ target }) =>
					onChange(
						typeof value === "boolean"
							? target.checked
							: target.checked
								? "auto"
								: "off",
					)
				}
			/>
		);
	}
	if (choices) {
		return (
			<SelectField
				label={name}
				hint={about}
				disabled={isLocked}
				value={String(value)}
				onChange={({ target }) => onChange(target.value as Settings[SettingKey])}
			>
				{Object.entries(choices).map(([choice, text]) => (
					<option key={choice} value={choice}>
						{text}
					</option>
				))}
			</SelectField>
		);
	}

	const number = value as number;
	const inDays =
		kind === "hours" && number >= 48 ? `That is ${describeSetting(id, number)}.` : "";

	return (
		<TextField
			label={name}
			hint={[about, inDays].filter(Boolean).join(" ")}
			type="number"
			required
			min={min}
			max={max}
			step={kind.endsWith("bytes") ? "any" : 1}
			unit={UNITS[kind]}
			disabled={isLocked}
			value={Number.isNaN(number) ? "" : toField(kind, number)}
			onChange={({ target }) => onChange(fromField(kind, target.valueAsNumber))}
		/>
	);
}

/** An edit can hold null itself: "all formats". */
const valueNow = <T,>(edit: { value: T } | null | undefined, effective: T): T =>
	edit ? edit.value : effective;

function toPatch(edits: Edits) {
	const entries = Object.entries(edits) as [SettingKey, Edits[SettingKey]][];

	return {
		set: Object.fromEntries(
			entries.flatMap(([key, edit]) => (edit ? [[key, edit.value]] : [])),
		) as SettingValues,
		reset: entries.flatMap(([key, edit]) => (edit === null ? [key] : [])),
	};
}

/** Whether a request that waits would change this setting. */
const concernsSetting = ({ set, reset }: Record<string, unknown>, key: SettingKey): boolean =>
	key in ((set ?? {}) as object) || ((reset ?? []) as string[]).includes(key);

interface SaveProps {
	departmentId: string | undefined;
	edits: Edits;
	/** The values before, for saying what is different. */
	before: Settings;
	onClose: () => void;
	onSaved: (result: unknown, patch: ReturnType<typeof toPatch>) => void;
}

function SaveDialog({ departmentId, edits, before, onClose, onSaved }: SaveProps) {
	const patch = { ...(departmentId && { departmentId }), ...toPatch(edits) };
	const preview = useQuery(trpc.settings.preview.queryOptions(patch, { gcTime: 0 }));
	const deleted = preview.data?.filesDeleted ?? 0;

	return (
		<ActionDialog
			title="Save these changes?"
			action={deleted > 0 ? `Save and delete ${count(deleted, "file")}` : "Save changes"}
			isDangerous={deleted > 0}
			asksReason
			run={(reason) => client.settings.change.mutate({ ...patch, reason })}
			done={(result) =>
				isPending(result)
					? "Sent for approval. A second person has to approve it."
					: "Changes saved."
			}
			onDone={(result) => onSaved(result, patch)}
			onClose={onClose}
		>
			<ul>
				{(Object.keys(edits) as SettingKey[]).map((key) => (
					<li key={key}>
						{FIELDS[key].name}:{" "}
						<strong>{describeChange(key, before[key], edits[key]?.value)}</strong>
					</li>
				))}
			</ul>
			{deleted > 0 && (
				<Notice tone="bad">
					<p className="strong">
						{count(deleted, "stored file")} will be deleted soon after.
					</p>
					<p>They are older than the new storage time.</p>
				</Notice>
			)}
		</ActionDialog>
	);
}

interface OneSettingProps {
	id: SettingKey;
	edit: Edits[SettingKey];
	saved: Settings[SettingKey];
	isLocked: boolean;
	/** The department has a value of its own and can give it up. */
	canFollow: boolean;
	onEdit: (change: Edits[SettingKey]) => void;
}

function OneSetting({ id, edit, saved, isLocked, canFollow, onEdit }: OneSettingProps) {
	return (
		<div className="stack-tight" id={settingAnchor(id)}>
			<SettingField
				id={id}
				value={valueNow(edit, saved)}
				isLocked={isLocked}
				onChange={(value) => onEdit({ value } as never)}
			/>
			{canFollow && edit !== null && !isLocked && (
				<div>
					<Button kind="quiet" onClick={() => onEdit(null)}>
						Use the organisation's value
					</Button>
				</div>
			)}
			{edit === null && <p className="small">Will use the organisation's value again.</p>}
		</div>
	);
}

/** Quick search leads to one setting: the browser could not find it before it was loaded. */
function useShownSetting(isLoaded: boolean) {
	const { hash } = useLocation();

	useEffect(() => {
		const setting = isLoaded && hash ? document.getElementById(hash) : null;
		setting?.scrollIntoView({ block: "center" });
		setting?.querySelector<HTMLElement>("input, select")?.focus({ preventScroll: true });
	}, [hash, isLoaded]);
}

interface FieldsProps {
	departmentId: string | undefined;
	own: object;
	effective: Settings;
	edits: Edits;
	isLocked: (key: SettingKey) => boolean;
	onEdit: (key: SettingKey, change: Edits[SettingKey]) => void;
}

function Fields({ departmentId, own, effective, edits, isLocked, onEdit }: FieldsProps) {
	return SETTING_GROUPS.map(({ name, keys }) => {
		const shown = keys.filter((key) => !departmentId || FIELDS[key].needs);

		return (
			shown.length > 0 && (
				<Section key={name} title={name}>
					{shown.map((key) => (
						<OneSetting
							key={key}
							id={key}
							edit={edits[key]}
							saved={effective[key]}
							isLocked={isLocked(key)}
							canFollow={departmentId !== undefined && key in own}
							onEdit={(change) => onEdit(key, change)}
						/>
					))}
				</Section>
			)
		);
	});
}

/** The settings of the organisation, or the limits of one department. */
export function SettingsForm({ departmentId }: { departmentId?: string }) {
	const me = useMe();
	const query = useQuery(trpc.settings.get.queryOptions(departmentId ? { departmentId } : {}));
	const [edits, setEdits] = useState<Edits>({});
	const [isSaving, setSaving] = useState(false);
	const [waiting, noteWaiting] = useWaiting(
		"settings.change",
		(input) => (input.departmentId ?? undefined) === departmentId,
	);
	useShownSetting(query.data !== undefined);
	const isLocked = (key: SettingKey) => {
		const needs = departmentId ? FIELDS[key].needs : "settings.manage";
		if (!needs || waiting.some((request) => concernsSetting(request.input, key))) return true;

		return !(may(me, needs) || (departmentId && mayHere(me, needs, departmentId)));
	};

	return (
		<Loaded query={query} what="the settings">
			{({ own, effective }) => (
				<form
					className="stack-wide measure"
					onSubmit={(event) => {
						event.preventDefault();
						setSaving(true);
					}}
				>
					<WaitingNotice requests={waiting} />
					<Fields
						departmentId={departmentId}
						own={own}
						effective={effective}
						edits={edits}
						isLocked={isLocked}
						onEdit={(key, change) => setEdits({ ...edits, [key]: change })}
					/>
					<SaveBar changes={Object.keys(edits).length} onUndo={() => setEdits({})} />
					{isSaving && (
						<SaveDialog
							departmentId={departmentId}
							edits={edits}
							before={effective}
							onClose={() => setSaving(false)}
							onSaved={(result, patch) => {
								noteWaiting(result, patch);
								setEdits({});
							}}
						/>
					)}
				</form>
			)}
		</Loaded>
	);
}
