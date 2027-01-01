import {
	DEPARTMENT_PERMISSIONS,
	type DepartmentPermission,
	PROTECTED_PERMISSIONS,
} from "@paperwasp/backend/permissions";
import { useState } from "react";
import { client } from "../api/client";
import { PERMISSION_TEXT } from "../permissions";
import { may } from "../session/departments";
import { useMe } from "../session/session";
import { ActionDialog } from "../ui/ActionDialog";
import { SaveBar } from "../ui/SaveBar";
import { isPending } from "../useAction";
import { useWaiting, WaitingNotice } from "../waiting";
import {
	changedStances,
	type Rule,
	type Stance,
	type Stances,
	toRule,
	toStances,
	whyLocked,
} from "./overrides";
import styles from "./PermissionGrid.module.css";

const STANCES: { stance: Stance; name: string }[] = [
	{ stance: "allow", name: "Allow" },
	{ stance: "inherit", name: "Inherit" },
	{ stance: "deny", name: "Deny" },
];

export type Target = { roleId: string } | { userId: string };

interface RowProps {
	permission: DepartmentPermission;
	value: Stance;
	/** What applies without a rule here, when that is known. */
	inherited: boolean | undefined;
	/** A change to this rule waits for approval. */
	isLocked: boolean;
	whyNot: (stance: Stance) => string | undefined;
	onChange: (stance: Stance) => void;
}

function GridRow({ permission, value, inherited, isLocked, whyNot, onChange }: RowProps) {
	const { name, about } = PERMISSION_TEXT[permission];
	const reasons = new Set(STANCES.map(({ stance }) => whyNot(stance)).filter(Boolean));

	return (
		<fieldset className={styles.row}>
			<legend className={styles.text}>
				<span className="strong">{name}</span>
				{PROTECTED_PERMISSIONS.has(permission) && (
					<span className={styles.protected}>Protected</span>
				)}
				<span className="muted small">{about}</span>
				{[...reasons].map((reason) => (
					<span key={reason} className="muted small">
						{reason}
					</span>
				))}
			</legend>
			<div className={styles.choices}>
				{STANCES.map(({ stance, name: stanceName }) => (
					<label key={stance} className={styles[stance]}>
						<input
							type="radio"
							name={permission}
							checked={value === stance}
							disabled={
								value !== stance && (isLocked || whyNot(stance) !== undefined)
							}
							onChange={() => onChange(stance)}
						/>
						{stanceName}
					</label>
				))}
				{value === "inherit" && (
					<p className={styles.result}>
						{inherited === undefined
							? "As in their roles"
							: `As in the roles (${inherited ? "allowed" : "not allowed"})`}
					</p>
				)}
			</div>
		</fieldset>
	);
}

interface Props {
	departmentId: string;
	target: Target;
	/** Whom the rules are for, as in "Everyone". */
	name: string;
	isEveryone: boolean;
	rule: Rule;
	inherited?: (permission: DepartmentPermission) => boolean;
}

/** Allow, inherit or deny for one role or person in one department. */
interface SaveProps extends Pick<Props, "departmentId" | "target" | "name"> {
	stances: Stances;
	changed: readonly DepartmentPermission[];
	onDone: (result: unknown) => void;
	onClose: () => void;
}

function SaveRule({ departmentId, target, name, stances, changed, onDone, onClose }: SaveProps) {
	return (
		<ActionDialog
			title={`Change permissions for ${name}?`}
			action="Save permissions"
			asksReason
			run={(reason) =>
				client.departments.setOverride.mutate({
					departmentId,
					target,
					...toRule(stances),
					reason,
				})
			}
			done={(result) =>
				isPending(result)
					? "Sent for approval. A second person has to approve it."
					: "Permissions saved."
			}
			onDone={onDone}
			onClose={onClose}
		>
			<ul>
				{changed.map((permission) => (
					<li key={permission}>
						{PERMISSION_TEXT[permission].name}:{" "}
						<strong>
							{STANCES.find((one) => one.stance === stances[permission])?.name}
						</strong>
					</li>
				))}
			</ul>
		</ActionDialog>
	);
}

export function PermissionGrid({ departmentId, target, name, isEveryone, rule, inherited }: Props) {
	const me = useMe();
	const saved = toStances(rule);
	const [stances, setStances] = useState<Stances>(saved);
	const [isSaving, setSaving] = useState(false);
	const changed = changedStances(saved, stances);
	const [waiting, noteWaiting] = useWaiting(
		"department.set_override",
		(input) =>
			input.departmentId === departmentId &&
			Object.values(input.target ?? {}).includes(Object.values(target)[0]),
	);
	const caller = {
		held: me.departments.find(({ id }) => id === departmentId)?.permissions ?? [],
		isAdministrator: may(me, "administrator"),
		isEveryone,
	};

	return (
		<div className="stack">
			<WaitingNotice requests={waiting} />
			<div className={styles.grid}>
				{DEPARTMENT_PERMISSIONS.map((permission) => (
					<GridRow
						key={permission}
						permission={permission}
						value={stances[permission]}
						inherited={inherited?.(permission)}
						isLocked={waiting.length > 0}
						whyNot={(stance) => whyLocked(permission, stance, caller)}
						onChange={(stance) => setStances({ ...stances, [permission]: stance })}
					/>
				))}
			</div>
			<SaveBar
				changes={changed.length}
				onSave={() => setSaving(true)}
				onUndo={() => setStances(saved)}
			/>
			{isSaving && (
				<SaveRule
					{...{ departmentId, target, name, stances, changed }}
					onDone={(result) => {
						if (!isPending(result)) return;
						noteWaiting(result, { departmentId, target });
						setStances(saved);
					}}
					onClose={() => setSaving(false)}
				/>
			)}
		</div>
	);
}
