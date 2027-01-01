type Value = string | number | null;

/** A spreadsheet runs text that starts like this, and people choose their own names. */
const LOOKS_LIKE_A_FORMULA = /^[=+\-@\t\r]/;

function cell(value: Value): string {
	if (typeof value === "number") return String(value);

	const text = value ?? "";
	const safe = LOOKS_LIKE_A_FORMULA.test(text) ? `'${text}` : text;

	return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export const toCsv = (head: readonly string[], rows: readonly (readonly Value[])[]): string =>
	[head, ...rows].map((row) => `${row.map(cell).join(",")}\r\n`).join("");

export function saveFile(name: string, content: BlobPart, type: string): void {
	const url = URL.createObjectURL(new Blob([content], { type }));
	const link = document.createElement("a");
	link.href = url;
	link.download = name;
	link.click();
	// Not at once: some browsers start reading only after this turn.
	setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** With a byte order mark, without which Excel reads umlauts wrongly. */
export const saveCsv = (name: string, csv: string): void =>
	saveFile(name, `\uFEFF${csv}`, "text/csv;charset=utf-8");
