import { type Catalogue, commonTargets, suggest, targetsFor } from "./catalogue";

/** What the person chose: for a source format, and for single files. */
export interface Chosen {
	byFormat: Readonly<Record<string, string>>;
	byFile: Readonly<Record<string, string>>;
}
export interface PlannedFile {
	key: string;
	from: string;
}
export interface Line {
	/** The source formats this choice is for. */
	from: readonly string[];
	targets: readonly string[];
	value: string | undefined;
}

/**
 * One question when all files can become the same thing, otherwise one for each source
 * format. `last` is what the person chose for a format on an earlier day.
 */
export function planLines(
	catalogue: Catalogue,
	formats: readonly string[],
	allowed: readonly string[] | null,
	chosen: Chosen["byFormat"],
	last: Chosen["byFormat"],
): Line[] {
	const wish = (from: string, targets: readonly string[]) => {
		const own = chosen[from];

		return own && targets.includes(own) ? own : suggest(from, targets, last[from]);
	};
	const common = commonTargets(catalogue, formats, allowed);

	if (common.length > 0) {
		// Photos that are JPEG already do not decide what the others become.
		const inTurn = [...formats].sort((a, b) => Number(a === "jpeg") - Number(b === "jpeg"));
		const wishes = inTurn.map((from) => wish(from, targetsFor(catalogue, from, allowed)));
		const value = wishes.find((to) => to !== undefined && common.includes(to)) ?? common[0];

		return [{ from: formats, targets: common, value }];
	}

	const lines = formats.map((from) => {
		const targets = targetsFor(catalogue, from, allowed);

		return { from: [from], targets, value: wish(from, targets) };
	});
	const isJpegWanted = lines.some(({ from, value }) => value === "jpeg" && from[0] !== "jpeg");

	return lines.map((line) =>
		line.from[0] === "jpeg" && isJpegWanted && !chosen.jpeg && line.targets.includes("jpeg")
			? { ...line, value: "jpeg" }
			: line,
	);
}

/** Undefined when the department allows nothing that this file can become. */
export function targetOf(
	file: PlannedFile,
	lines: readonly Line[],
	byFile: Chosen["byFile"],
): string | undefined {
	return byFile[file.key] ?? lines.find(({ from }) => from.includes(file.from))?.value;
}
