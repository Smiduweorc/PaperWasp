/**
 * Which uploads were not finished, so that choosing the same file again goes on where it
 * stopped. A page cannot open a file by itself, so the person has to choose it.
 */
const KEY = "paperwasp.uploads";
const KEPT_MAX = 200;

type Saved = Record<string, string>;

const nameOf = (file: File) => `${file.name}|${file.size}|${file.lastModified}`;

function read(): Saved {
	try {
		return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Saved;
	} catch {
		return {};
	}
}

function write(saved: Saved): void {
	try {
		const newest = Object.entries(saved).slice(-KEPT_MAX);
		localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(newest)));
	} catch {
		// A full or blocked storage only costs the resuming.
	}
}

export const savedUploads = {
	find: (file: File): string | undefined => read()[nameOf(file)],
	keep: (file: File, id: string): void => write({ ...read(), [nameOf(file)]: id }),
	forget(file: File): void {
		const { [nameOf(file)]: _gone, ...others } = read();
		write(others);
	},
};
