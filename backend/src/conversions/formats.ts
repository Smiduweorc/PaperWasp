import { fileTypeFromBuffer } from "file-type";
import { INPUT_FORMATS, OTHER_NAMES } from "./catalogue";

/** How much of a file the check reads. */
export const CHECKED_BYTES = 4_100;

/** What the detector may call a format it cannot tell apart from its relatives. */
const SEEN_AS: Record<string, readonly string[]> = {
	jpeg: ["jpg"],
	tiff: ["tif"],
	heic: ["heic", "heif"],
	png: ["png", "apng"],
	docx: ["docx", "zip"],
	xlsx: ["xlsx", "zip"],
	pptx: ["pptx", "zip"],
	odt: ["odt", "zip"],
	ods: ["ods", "zip"],
	odp: ["odp", "zip"],
	epub: ["epub", "zip"],
	doc: ["cfb"],
	xls: ["cfb"],
	ppt: ["cfb"],
	mp4: ["mp4", "m4v", "m4a", "mov"],
	mov: ["mov", "mp4", "qt"],
	mkv: ["mkv", "webm"],
	webm: ["webm", "mkv"],
	m4a: ["m4a", "mp4"],
	ogg: ["ogg", "oga", "ogx", "opus"],
	opus: ["opus", "ogg"],
	mobi: ["mobi"],
	azw3: ["mobi"],
	ts: ["mts"],
	wmv: ["asf"],
	wma: ["asf"],
	aiff: ["aif"],
	m4b: ["m4b", "m4a", "mp4"],
	mka: ["mkv", "webm"],
	fb2: ["xml"],
	svg: ["xml", "svg"],
	html: ["xml", "html"],
	xml: ["xml", "svg", "rss"],
};
/** Plain text has no signature, so the detector says nothing about it. */
const UNMARKED: ReadonlySet<string> = new Set([
	"md",
	"rst",
	"org",
	"tex",
	"html",
	"svg",
	"fb2",
	"xml",
	"json",
	"yaml",
	"toml",
	"csv",
	"tsv",
	"jsonl",
	"srt",
	"ass",
	"txt",
	"mobi",
	"azw3",
	"mp3",
]);

/** The format a file name claims, or undefined when we do not convert it. */
export function formatFromName(name: string): string | undefined {
	const extension = /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toLowerCase() ?? "";
	const format = OTHER_NAMES[extension] ?? extension;

	return INPUT_FORMATS.includes(format) ? format : undefined;
}

/**
 * The detector follows a pointer that is often past the bytes we have, and then gives up.
 * Classic and BigTIFF, in both byte orders.
 */
function isTiff(start: Uint8Array): boolean {
	const signature = String.fromCharCode(...start.subarray(0, 4));

	return ["II*\0", "II+\0", "MM\0*", "MM\0+"].includes(signature);
}

/**
 * A first check that the content is what the name says, so that people hear about a mix-up
 * at once. The worker looks again, in its sandbox, and that check is the one that counts.
 */
export async function contentMatches(format: string, start: Uint8Array): Promise<boolean> {
	const detected = isTiff(start) ? "tif" : (await fileTypeFromBuffer(start))?.ext;

	if (!detected) return UNMARKED.has(format);

	return (SEEN_AS[format] ?? [format]).includes(detected);
}

const OLE = [0xd0, 0xcf, 0x11, 0xe0];
const NEW_OFFICE: ReadonlySet<string> = new Set(["docx", "xlsx", "pptx"]);

/** Office wraps a protected docx in the container of the old formats. */
export async function mismatchMessage(format: string, start: Uint8Array): Promise<string> {
	if (NEW_OFFICE.has(format) && OLE.every((byte, index) => start[index] === byte)) {
		return "This file has a password, or it is an older Office file with a new ending. Remove the password or correct the ending, and upload it again.";
	}

	const detected = isTiff(start) ? "tif" : (await fileTypeFromBuffer(start))?.ext;
	const real = detected && (OTHER_NAMES[detected] ?? detected);

	if (!real || real === "cfb" || real === "zip") {
		return `This is not a ${format.toUpperCase()} file, or it is damaged. Check the original and upload it again.`;
	}

	return `This is a ${real.toUpperCase()} file, but its name says ${format.toUpperCase()}. Change the ending to .${real} and upload it again.`;
}
