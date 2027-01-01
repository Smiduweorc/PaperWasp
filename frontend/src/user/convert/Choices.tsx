import type { inferOutput } from "@trpc/tanstack-react-query";
import type { trpc } from "../../shared/api/client";
import { count } from "../../shared/format";
import { byName, formatName } from "../../shared/formats";
import { useStore } from "../../shared/store";
import { Button } from "../../shared/ui/Button";
import { SelectField } from "../../shared/ui/Field";
import { Notice } from "../../shared/ui/States";
import styles from "./Choices.module.css";
import { type Catalogue, formatOf, isZipOfPages, targetsFor } from "./catalogue";
import { FileList } from "./FileList";
import { MoreOptions } from "./MoreOptions";
import { type Line, planLines, targetOf } from "./plan";
import {
	type Assignment,
	cancelStart,
	change,
	clearFiles,
	convertible,
	draft,
	lastTargets,
	start,
} from "./store";
import type { UploadItem } from "./uploads";

export type Limits = inferOutput<typeof trpc.settings.get>["effective"];

function TargetSelect({ line, isAlone }: { line: Line; isAlone: boolean }) {
	const { byFormat, phase } = useStore(draft);
	const names = line.from.map(formatName).join(", ");

	if (line.targets.length === 0) {
		return (
			<Notice tone="care">
				<p>Your department does not convert {names} files.</p>
			</Notice>
		);
	}

	return (
		<SelectField
			label={isAlone ? "Convert to" : `Convert ${names} to`}
			value={line.value}
			disabled={phase !== "choosing"}
			onChange={({ target }) =>
				change({
					byFormat: {
						...byFormat,
						...Object.fromEntries(line.from.map((from) => [from, target.value])),
					},
					// A new answer for all of them replaces those for single files.
					byFile: {},
				})
			}
		>
			{byName(line.targets).map((to) => (
				<option key={to} value={to}>
					{formatName(to)}
				</option>
			))}
		</SelectField>
	);
}

/** "Convert the 6 other files" when some failed or cannot be converted. */
const convertLabel = (going: number, all: number): string =>
	going === all || going === 0
		? `Convert ${count(all, "file")}`
		: `Convert the ${going === 1 ? "other file" : count(going, "other file")}`;

/** "2 files are already JPEG and keep that format." */
function sayKept(kept: readonly Assignment[]): string {
	const formats = [...new Set(kept.map(({ to }) => formatName(to)))];
	const isOne = kept.length === 1;

	return `${count(kept.length, "file")} ${isOne ? "is" : "are"} already ${formats.join(" or ")} and ${isOne ? "keeps" : "keep"} that format.`;
}

/** What each file becomes. A file without a target is missing from `assigned`. */
function usePlan(catalogue: Catalogue, items: readonly UploadItem[], limits: Limits | undefined) {
	const { byFormat, byFile } = useStore(draft);
	const allowed = limits?.allowedTargets ?? null;
	// A file that was refused does not decide what the others can become.
	const good = items.filter(({ state }) => state !== "failed");
	const files = (good.length > 0 ? good : items).map(({ key, file }) => ({
		key,
		from: formatOf(catalogue, file.name) ?? "",
	}));
	const formats = [...new Set(files.map(({ from }) => from))];
	const lines = planLines(catalogue, formats, allowed, byFormat, lastTargets());
	const assigned = files.flatMap((file): Assignment[] => {
		const to = targetOf(file, lines, byFile);

		return to ? [{ ...file, to }] : [];
	});

	return { allowed, lines, assigned };
}

interface Props {
	catalogue: Catalogue;
	items: readonly UploadItem[];
	limits: Limits | undefined;
}

export function Choices({ catalogue, items, limits }: Props) {
	const { phase, error } = useStore(draft);
	const { allowed, lines, assigned } = usePlan(catalogue, items, limits);
	const isStarting = phase !== "choosing";
	const going = convertible(assigned, items);
	const kept = going.filter(({ from, to }) => from === to);

	return (
		<form
			className="stack"
			onSubmit={(event) => {
				event.preventDefault();
				void start(catalogue, going);
			}}
		>
			<div className={styles.lines}>
				{lines.map((line) => (
					<TargetSelect key={line.from.join()} line={line} isAlone={lines.length === 1} />
				))}
			</div>
			{going.some(isZipOfPages) && (
				<p className="muted">A PDF becomes a ZIP file with one picture per page.</p>
			)}
			{kept.length > 0 && kept.length < going.length && (
				<p className="muted">{sayKept(kept)}</p>
			)}
			<MoreOptions catalogue={catalogue} choices={going} limits={limits} />
			<div className={styles.go}>
				<Button
					kind="primary"
					type="submit"
					busy={isStarting}
					disabled={going.length === 0}
				>
					{phase === "starting"
						? "Starts after the upload"
						: convertLabel(going.length, items.length)}
				</Button>
				{phase === "starting" && <Button onClick={cancelStart}>Cancel</Button>}
				{!isStarting && (
					<Button kind="quiet" onClick={clearFiles}>
						Remove all
					</Button>
				)}
			</div>
			{error && (
				<p role="alert" className={styles.error}>
					{error}
				</p>
			)}
			<FileList
				items={items}
				targets={new Map(assigned.map(({ key, to }) => [key, to]))}
				choicesOf={(name) =>
					targetsFor(catalogue, formatOf(catalogue, name) ?? "", allowed)
				}
			/>
		</form>
	);
}
