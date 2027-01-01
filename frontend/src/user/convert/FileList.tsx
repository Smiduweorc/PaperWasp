import { memo, useState } from "react";
import { formatBytes, formatNumber } from "../../shared/format";
import { byName, formatName } from "../../shared/formats";
import { useStore } from "../../shared/store";
import { Button } from "../../shared/ui/Button";
import { Cell, type CellState } from "../../shared/ui/Cell";
import { CombProgress } from "../../shared/ui/CombProgress";
import { SelectField } from "../../shared/ui/Field";
import { RecordRow, Records } from "../../shared/ui/Records";
import styles from "./FileList.module.css";
import { change, draft, removeFile, uploads } from "./store";
import type { UploadItem } from "./uploads";

/** Enough to check what was dropped, without drawing a thousand rows. */
const SHOWN_AT_FIRST = 50;
const CELLS: Record<UploadItem["state"], CellState> = {
	waiting: "waiting",
	uploading: "working",
	ready: "done",
	failed: "failed",
};

function State({ item }: { item: UploadItem }) {
	const { state, sentBytes, file, error } = item;

	if (state === "failed") return <span className={styles.error}>{error}</span>;
	if (state === "ready") return <>{formatBytes(file.size)}, uploaded</>;
	if (state === "waiting") return <>{formatBytes(file.size)}, waiting</>;

	return (
		<span className={styles.progress}>
			<CombProgress
				label={`Upload of ${file.name}`}
				percent={(sentBytes / Math.max(1, file.size)) * 100}
			/>
			{formatBytes(sentBytes)} of {formatBytes(file.size)}
		</span>
	);
}

interface RowProps {
	item: UploadItem;
	target: string | undefined;
	/** Set while formats are chosen for each file. */
	targets: readonly string[] | undefined;
	isLocked: boolean;
	mayRemove: boolean;
}

function OwnTarget({ item, target, targets, isLocked }: RowProps) {
	return (
		<SelectField
			label={`Convert ${item.file.name} to`}
			labelHidden
			disabled={isLocked}
			value={target}
			onChange={({ target: { value } }) =>
				change({ byFile: { ...draft.get().byFile, [item.key]: value } })
			}
		>
			{byName(targets ?? []).map((to) => (
				<option key={to} value={to}>
					{formatName(to)}
				</option>
			))}
		</SelectField>
	);
}

const Row = memo(function Row(props: RowProps) {
	const { key, file, state } = props.item;

	return (
		<RecordRow
			mark={<Cell state={CELLS[state]} />}
			title={file.name}
			detail={<State item={props.item} />}
			facts={props.targets && <OwnTarget {...props} />}
			actions={
				<>
					{state === "failed" && (
						<Button
							onClick={() => uploads.retry(key)}
							aria-label={`Try again: ${file.name}`}
						>
							Try again
						</Button>
					)}
					{props.mayRemove && (
						<Button
							kind="quiet"
							onClick={() => removeFile(key)}
							aria-label={`Remove ${file.name}`}
						>
							Remove
						</Button>
					)}
				</>
			}
		/>
	);
});

interface Props {
	items: readonly UploadItem[];
	targets: ReadonlyMap<string, string>;
	choicesOf: (name: string) => readonly string[];
}

export function FileList({ items, targets, choicesOf }: Props) {
	const { phase, byFile } = useStore(draft);
	const [isEach, setEach] = useState(Object.keys(byFile).length > 0);
	const [isAll, showAll] = useState(false);
	// What needs the person comes first, wherever it was dropped.
	const failed = items.filter(({ state }) => state === "failed");
	const ordered =
		failed.length > 0 ? [...failed, ...items.filter(({ state }) => state !== "failed")] : items;
	const shown = isAll ? ordered : ordered.slice(0, SHOWN_AT_FIRST);

	return (
		<div className="stack-tight">
			<Records label="Files to convert">
				{shown.map((item) => (
					<Row
						key={item.key}
						item={item}
						target={targets.get(item.key)}
						targets={isEach ? choicesOf(item.file.name) : undefined}
						isLocked={phase !== "choosing"}
						mayRemove={phase !== "sending"}
					/>
				))}
			</Records>
			<div className="row">
				{shown.length < items.length && (
					<Button onClick={() => showAll(true)}>
						Show all {formatNumber(items.length)} files
					</Button>
				)}
				{items.length > 1 && !isEach && phase === "choosing" && (
					<Button kind="quiet" onClick={() => setEach(true)}>
						Choose a format for each file
					</Button>
				)}
			</div>
		</div>
	);
}
