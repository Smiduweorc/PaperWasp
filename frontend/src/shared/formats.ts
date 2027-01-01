export { INPUT_FORMATS, TARGET_FORMATS } from "@paperwasp/backend/catalogue";

const NAMES: Record<string, string> = {
	docx: "Word (DOCX)",
	doc: "Word (DOC)",
	xlsx: "Excel (XLSX)",
	xls: "Excel (XLS)",
	pptx: "PowerPoint (PPTX)",
	ppt: "PowerPoint (PPT)",
	md: "Markdown",
	txt: "Plain text",
	webp: "WebP",
	webm: "WebM",
};

export const formatName = (format: string): string => NAMES[format] ?? format.toUpperCase();

/** In the order of the names people see, so that Word (DOCX) stands under W. */
export const byName = <Format extends string>(formats: readonly Format[]): Format[] =>
	[...formats].sort((a, b) => formatName(a).localeCompare(formatName(b)));
