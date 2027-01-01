import { client, queryClient } from "../../shared/api/client";
import { describeError } from "../../shared/api/errors";
import { formatName } from "../../shared/formats";
import { createStore } from "../../shared/store";
import { notify } from "../../shared/ui/notices";
import { applicableOptions, type Catalogue, type OptionValues } from "./catalogue";
import { putPart } from "./putPart";
import { savedUploads } from "./savedUploads";
import { type UploadItem, Uploads } from "./uploads";

/** The most files one conversion can hold. */
export const FILES_MAX = 1_000;
const LAST_KEY = "paperwasp.lastTargets";

interface Draft {
	/** Where the files are being uploaded to. Fixed once the first one is added. */
	departmentId: string | undefined;
	byFormat: Record<string, string>;
	byFile: Record<string, string>;
	options: OptionValues;
	keepHours: number | undefined;
	/** Names of dropped files that were not taken, with a sentence that says why. */
	leftOut: { reason: string; names: string[] }[];
	/** "starting" still waits for uploads and can be cancelled, "sending" cannot. */
	phase: "choosing" | "starting" | "sending";
	error: string | undefined;
	/** The conversion that was just started, until the page has opened it. */
	started: string | undefined;
	/** One per attempt to start, so that sending it twice makes one conversion. */
	idempotencyKey: string | undefined;
}

const EMPTY: Draft = {
	departmentId: undefined,
	byFormat: {},
	byFile: {},
	options: {},
	keepHours: undefined,
	leftOut: [],
	phase: "choosing",
	error: undefined,
	started: undefined,
	idempotencyKey: undefined,
};

export const draft = createStore<Draft>(EMPTY);

const waitOnline = () =>
	navigator.onLine
		? Promise.resolve()
		: new Promise<void>((resolve) =>
				addEventListener("online", () => resolve(), { once: true }),
			);

export const uploads = new Uploads({
	create({ name, size }) {
		const { departmentId } = draft.get();
		if (!departmentId) throw new Error("Choose a department first.");

		return client.files.createUpload.mutate({ departmentId, name, size });
	},
	resume: (id) => client.files.resumeUpload.query({ id }),
	complete: (id, parts) => client.files.completeUpload.mutate({ id, parts }),
	putPart,
	saved: savedUploads,
	async wait(ms) {
		await new Promise((resolve) => setTimeout(resolve, ms));
		await waitOnline();
	},
	describe: describeError,
});

/** Every change makes it a different conversion, so the old key no longer fits. */
export function change(patch: Partial<Draft>): void {
	draft.set({ ...patch, idempotencyKey: undefined, error: undefined });
}

export function lastTargets(): Record<string, string> {
	try {
		return JSON.parse(localStorage.getItem(LAST_KEY) ?? "{}") as Record<string, string>;
	} catch {
		return {};
	}
}

/** `from` is the format of a file, or undefined when nothing can be made of it. */
export type Reader = (name: string) => string | undefined;

/** Why a file is not taken, as a whole sentence, or undefined when it is. */
export function whyLeftOut(
	{ name, size }: { name: string; size: number },
	formatOf: Reader,
	accepted: readonly string[] | null,
): string | undefined {
	const format = formatOf(name);

	if (!format) return "PaperWasp cannot convert files of this type.";
	if (accepted && !accepted.includes(format))
		return `Your department does not accept ${formatName(format)} files.`;

	return size === 0 ? "Empty files cannot be converted." : undefined;
}

export function addFiles(
	files: File[],
	departmentId: string,
	formatOf: Reader,
	accepted: readonly string[] | null,
): void {
	const room = Math.max(0, FILES_MAX - uploads.items().length);
	const reasons = new Map(files.map((file) => [file, whyLeftOut(file, formatOf, accepted)]));
	const taken = files.filter((file) => !reasons.get(file));
	for (const file of taken.slice(room))
		reasons.set(file, `One conversion can hold ${FILES_MAX} files.`);
	const groups = Map.groupBy(
		files.filter((file) => reasons.get(file)),
		(file) => reasons.get(file) ?? "",
	);

	change({
		departmentId,
		leftOut: [...groups].map(([reason, list]) => ({
			reason,
			names: list.map(({ name }) => name),
		})),
	});
	uploads.add(taken.slice(0, room));
}

export function removeFile(key: string): void {
	const fileId = uploads.remove(key);
	const { [key]: _gone, ...byFile } = draft.get().byFile;
	change({ byFile });
	// Nobody waits for this. What cannot be deleted now expires by itself.
	if (fileId) client.files.delete.mutate({ id: fileId }).catch(() => {});
}

export function clearFiles(): void {
	for (const { key } of uploads.items()) removeFile(key);
	draft.set(EMPTY);
}

let currentStart: symbol | undefined;

export interface Assignment {
	key: string;
	from: string;
	to: string;
}

/** Those that can be converted: uploaded or on their way, and with a target. */
export const convertible = (
	files: readonly Assignment[],
	items: readonly UploadItem[],
): Assignment[] => {
	const good = new Set(items.filter(({ state }) => state !== "failed").map(({ key }) => key));

	return files.filter(({ key }) => good.has(key));
};

/** Back to choosing. The uploads go on. */
export const cancelStart = () => change({ phase: "choosing" });

/** Waits for the uploads and starts the conversion, also while another page is open. */
export async function start(catalogue: Catalogue, chosen: readonly Assignment[]): Promise<void> {
	const { departmentId, options, keepHours, byFormat } = draft.get();
	const idempotencyKey = draft.get().idempotencyKey ?? crypto.randomUUID();
	if (!departmentId || draft.get().phase !== "choosing") return;

	const attempt = Symbol("start");
	currentStart = attempt;

	draft.set({ phase: "starting", idempotencyKey, error: undefined });
	await uploads.settled();
	// Cancelled meanwhile, and perhaps started again.
	if (draft.get().phase !== "starting" || currentStart !== attempt) return;

	const items = new Map(uploads.items().map((item) => [item.key, item]));
	// Files can still be removed during the upload.
	const files = chosen.filter(({ key }) => items.has(key));

	if (files.length === 0) return draft.set({ phase: "choosing" });
	if (files.some(({ key }) => items.get(key)?.state !== "ready")) {
		return draft.set({
			phase: "choosing",
			error: "Some files could not be uploaded. Try them again, or convert the others.",
		});
	}
	draft.set({ phase: "sending" });

	try {
		const job = await client.jobs.create.mutate({
			departmentId,
			idempotencyKey,
			...(keepHours && { keepHours }),
			tasks: files.map(({ key, from, to }) => ({
				fileId: items.get(key)?.fileId ?? "",
				to: to as never,
				options: applicableOptions(catalogue, { from, to }, options),
			})),
		});
		const used = Object.fromEntries(files.map(({ from, to }) => [from, to]));
		localStorage.setItem(LAST_KEY, JSON.stringify({ ...lastTargets(), ...used, ...byFormat }));
		for (const { key } of files) uploads.remove(key);
		// Files that failed stay on the page, and can be tried again there.
		const isRest = uploads.items().length > 0;
		draft.set({ ...EMPTY, ...(isRest && { departmentId }), started: job.id });
		void queryClient.invalidateQueries();
		if (!location.pathname.startsWith("/convert")) notify("Your conversion has started.");
	} catch (error) {
		draft.set({ phase: "choosing", error: describeError(error) });
	}
}

/** Closing the page would stop them. */
addEventListener("beforeunload", (event) => {
	if (uploads.items().some(({ state }) => state === "waiting" || state === "uploading")) {
		event.preventDefault();
	}
});
