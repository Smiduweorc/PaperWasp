import { queryOptions } from "@tanstack/react-query";

/** The answer of GET /api/v1/formats, which the server checks every request against. */
export interface Catalogue {
	conversions: readonly {
		family: string;
		from: readonly string[];
		to: readonly string[];
		options: readonly string[];
	}[];
	options: Readonly<Record<string, OptionRule>>;
}
export type OptionRule =
	| { type: "integer"; min: number; max: number; unit?: string }
	| { type: "choice"; values: readonly string[] }
	| { type: "boolean" };
export type OptionValues = Record<string, string | number | boolean>;

export const catalogueQuery = queryOptions({
	queryKey: ["formats"],
	queryFn: async (): Promise<Catalogue> => {
		const answer = await fetch("/api/v1/formats");
		if (!answer.ok) throw new Error("The list of formats could not be loaded.");

		return answer.json();
	},
	staleTime: Number.POSITIVE_INFINITY,
});

/** Other endings of the same format. The server has the same list in conversions/formats.ts. */
const OTHER_ENDINGS: Record<string, string> = {
	jpg: "jpeg",
	jpe: "jpeg",
	tif: "tiff",
	heif: "heic",
	htm: "html",
	markdown: "md",
	yml: "yaml",
	oga: "ogg",
	m4v: "mp4",
};

/** Undefined when files with this ending cannot be converted. */
export function formatOf(catalogue: Catalogue, name: string): string | undefined {
	const ending = /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toLowerCase() ?? "";
	const format = OTHER_ENDINGS[ending] ?? ending;

	return catalogue.conversions.some(({ from }) => from.includes(format)) ? format : undefined;
}

/** Only pictures may keep their format, to make them smaller. */
const mayStay = (family: string) => family === "image";

/** `allowed` is the department's own list; null allows everything on offer. */
export function targetsFor(
	catalogue: Catalogue,
	from: string,
	allowed: readonly string[] | null,
): string[] {
	const targets = catalogue.conversions
		.filter((group) => group.from.includes(from))
		.flatMap((group) => group.to.filter((to) => to !== from || mayStay(group.family)));

	return [...new Set(targets)].filter((to) => !allowed || allowed.includes(to));
}

export function commonTargets(
	catalogue: Catalogue,
	formats: readonly string[],
	allowed: readonly string[] | null,
): string[] {
	const [first = [], ...others] = formats.map((from) => targetsFor(catalogue, from, allowed));

	return first.filter((to) => others.every((targets) => targets.includes(to)));
}

/** What people most often want from each format, best first. */
const USUAL: [RegExp, string[]][] = [
	[/^(heic|bmp|tiff|avif|webp|gif)$/, ["jpeg", "png"]],
	[/^(png|svg)$/, ["jpeg", "png"]],
	[/^jpeg$/, ["png", "webp"]],
	[/^(docx?|odt|rtf|xlsx?|ods|pptx?|odp)$/, ["pdf"]],
	[/^(md|html)$/, ["docx"]],
	[/^pdf$/, ["png", "txt"]],
	[/^(mp4|mov|mkv|webm|avi)$/, ["mp4", "webm"]],
	[/^(mp3|wav|flac|ogg|opus|m4a)$/, ["mp3", "wav"]],
	[/^(epub|mobi|azw3|fb2)$/, ["epub", "pdf"]],
	[/^(csv|yaml|toml|xml|json)$/, ["json", "csv"]],
];

/** What was chosen last time for this format, or the usual choice. */
export function suggest(
	from: string,
	targets: readonly string[],
	last: string | undefined,
): string | undefined {
	const usual = USUAL.find(([pattern]) => pattern.test(from))?.[1] ?? [];

	return [last, ...usual, targets[0]].find((to) => to !== undefined && targets.includes(to));
}

export interface Choice {
	from: string;
	to: string;
}

export function optionsFor(catalogue: Catalogue, { from, to }: Choice): readonly string[] {
	return (
		catalogue.conversions.find((group) => group.from.includes(from) && group.to.includes(to))
			?.options ?? []
	);
}

/** Every option that does something for at least one of the files. */
export function offeredOptions(catalogue: Catalogue, choices: readonly Choice[]): string[] {
	const names = new Set(choices.flatMap((choice) => optionsFor(catalogue, choice)));

	return Object.keys(catalogue.options).filter((name) => names.has(name));
}

/** The server refuses an option that does not apply, so each file gets only its own. */
export function applicableOptions(
	catalogue: Catalogue,
	choice: Choice,
	values: OptionValues,
): OptionValues {
	const names = optionsFor(catalogue, choice);

	return Object.fromEntries(Object.entries(values).filter(([name]) => names.includes(name)));
}

export const isZipOfPages = ({ from, to }: Choice): boolean =>
	from === "pdf" && (to === "png" || to === "jpeg");
