/**
 * Every conversion on offer. The API checks requests against this list, the web app builds
 * its form from it, and the Go worker has one command per family and format. It imports
 * nothing, so all of them can use it.
 */

export const FAMILIES = ["image", "document", "media", "ebook", "data"] as const;
export type Family = (typeof FAMILIES)[number];

/** `media` files over the limit get their own queue, so that films do not hold up clips. */
export const QUEUES = [
	"convert.image",
	"convert.document",
	"convert.media",
	"convert.media-large",
	"convert.ebook",
	"convert.data",
] as const;
export type Queue = (typeof QUEUES)[number];
export const LARGE_MEDIA_BYTES = 1024 ** 3;

export type Option =
	| { type: "integer"; min: number; max: number; unit?: string }
	| { type: "choice"; values: readonly string[] }
	| { type: "boolean" };

interface Group {
	family: Family;
	from: readonly string[];
	to: readonly string[];
	options: readonly OptionName[];
}

export const OPTIONS = {
	/** Higher keeps more detail. For lossy image formats. */
	quality: { type: "integer", min: 1, max: 100 },
	/** The result fits inside these, and is never enlarged. */
	maxWidth: { type: "integer", min: 1, max: 16_384, unit: "px" },
	maxHeight: { type: "integer", min: 1, max: 16_384, unit: "px" },
	/** Removes camera, place and author data. On unless switched off. */
	stripMetadata: { type: "boolean" },
	/** For pages turned into pictures. */
	dpi: { type: "integer", min: 36, max: 600 },
	videoQuality: { type: "choice", values: ["small", "balanced", "high"] },
	audioBitrate: { type: "integer", min: 32, max: 320, unit: "kbit/s" },
} as const satisfies Record<string, Option>;
export type OptionName = keyof typeof OPTIONS;

const PICTURES = ["png", "jpeg", "webp", "avif", "tiff", "gif"] as const;
const VIDEO = [
	"mp4",
	"mov",
	"mkv",
	"webm",
	"avi",
	"ts",
	"flv",
	"wmv",
	"mpg",
	"3gp",
	"ogv",
] as const;
const VIDEO_TARGETS = ["mp4", "mkv", "webm", "mov", "avi", "ts"] as const;
const AUDIO_TARGETS = [
	"mp3",
	"wav",
	"flac",
	"ogg",
	"opus",
	"m4a",
	"aac",
	"aiff",
	"ac3",
	"wma",
] as const;
const AUDIO = [...AUDIO_TARGETS, "amr", "caf", "m4b", "mka"] as const;
const SUBTITLES = ["srt", "vtt", "ass"] as const;
const DATA = ["json", "jsonl", "yaml", "toml", "csv", "tsv", "xml"] as const;

/** Other file endings of a format. */
export const OTHER_NAMES: Readonly<Record<string, string>> = {
	jpg: "jpeg",
	jpe: "jpeg",
	tif: "tiff",
	heif: "heic",
	htm: "html",
	markdown: "md",
	rest: "rst",
	latex: "tex",
	yml: "yaml",
	oga: "ogg",
	m4v: "mp4",
	aif: "aiff",
	aifc: "aiff",
	mpeg: "mpg",
	ssa: "ass",
	ndjson: "jsonl",
};
const TEXT_DOCUMENTS = ["docx", "doc", "odt", "rtf"] as const;
const MARKUP_TARGETS = ["docx", "odt", "html", "md", "txt"] as const;

export const GROUPS: readonly Group[] = [
	{
		family: "image",
		from: [...PICTURES, "heic", "svg", "bmp"],
		to: PICTURES,
		options: ["quality", "maxWidth", "maxHeight", "stripMetadata"],
	},
	{
		family: "document",
		from: TEXT_DOCUMENTS,
		to: ["pdf", "docx", "odt", "html", "txt"],
		options: [],
	},
	{
		family: "document",
		from: ["xlsx", "xls", "ods"],
		to: ["pdf", "xlsx", "ods", "csv"],
		options: [],
	},
	{ family: "document", from: ["pptx", "ppt", "odp"], to: ["pdf", "pptx", "odp"], options: [] },
	{
		family: "document",
		from: ["md", "html"],
		to: MARKUP_TARGETS,
		options: [],
	},
	/** Not written: LaTeX can run commands and read files where somebody typesets it. */
	{ family: "document", from: ["rst", "org", "tex"], to: MARKUP_TARGETS, options: [] },
	{ family: "document", from: ["pdf"], to: ["txt"], options: [] },
	/** One picture per page, in a zip file. */
	{ family: "document", from: ["pdf"], to: ["png", "jpeg"], options: ["dpi"] },
	{
		family: "media",
		from: VIDEO,
		to: VIDEO_TARGETS,
		options: ["videoQuality", "maxHeight", "audioBitrate"],
	},
	/** Without sound, at 10 pictures a second, 480 px high at most unless asked. */
	{ family: "media", from: VIDEO, to: ["gif"], options: ["maxHeight"] },
	{ family: "media", from: [...VIDEO, ...AUDIO], to: AUDIO_TARGETS, options: ["audioBitrate"] },
	{ family: "media", from: SUBTITLES, to: SUBTITLES, options: [] },
	{
		family: "ebook",
		from: ["epub", "mobi", "azw3", "fb2"],
		to: ["epub", "mobi", "azw3", "pdf", "txt"],
		options: [],
	},
	{ family: "data", from: DATA, to: DATA, options: [] },
];

export interface Conversion {
	family: Family;
	options: readonly OptionName[];
}

/** Undefined when this conversion is not on offer. */
export function findConversion(from: string, to: string): Conversion | undefined {
	if (from === to && !(PICTURES as readonly string[]).includes(from)) return undefined;

	return GROUPS.find((group) => group.from.includes(from) && group.to.includes(to));
}

/** Pages of a PDF come out as one zip file of pictures. */
export function resultFormat(from: string, to: string): string {
	return from === "pdf" && (to === "png" || to === "jpeg") ? "zip" : to;
}

export function queueFor(family: Family, inputBytes: number): Queue {
	return family === "media" && inputBytes > LARGE_MEDIA_BYTES
		? "convert.media-large"
		: `convert.${family}`;
}

export const INPUT_FORMATS = [...new Set(GROUPS.flatMap((group) => group.from))].sort();
export const TARGET_FORMATS = [...new Set(GROUPS.flatMap((group) => group.to))].sort();

/** The most ClamAV can look at in one go. */
export const WHOLE_SCAN_BYTES = 2_000 * 1024 ** 2;

const PACKED = new Set(
	GROUPS.filter(({ family }) => family === "document" || family === "ebook").flatMap(
		(group) => group.from,
	),
);

/** A document hides its content in compressed parts, so half of one tells a scanner nothing. */
export const scansInPieces = (format: string): boolean => !PACKED.has(format);
