export interface PartUrl {
	number: number;
	size: number;
	url: string;
}
interface Part {
	number: number;
	etag: string;
}
interface Ticket {
	id: string;
	partBytes: number;
	parts: PartUrl[];
	/** Parts that are already stored, from an upload that was interrupted. */
	done?: Part[];
}

export interface UploadDeps {
	create: (file: { name: string; size: number }) => Promise<Ticket>;
	resume: (id: string) => Promise<Ticket>;
	complete: (id: string, parts: Part[]) => Promise<unknown>;
	/** Resolves with the ETag. Throws PartError. */
	putPart: (
		url: string,
		bytes: Blob,
		onProgress: (sent: number) => void,
		signal: AbortSignal,
	) => Promise<string>;
	/** Uploads that a closed page left behind, by file. */
	saved: {
		find: (file: File) => string | undefined;
		keep: (file: File, id: string) => void;
		forget: (file: File) => void;
	};
	wait: (ms: number, signal: AbortSignal) => Promise<void>;
	describe: (error: unknown) => string;
}

/** `expired`: the signed URL no longer works, and a new one will. */
export class PartError extends Error {
	readonly expired: boolean;

	constructor(message: string, { expired = false } = {}) {
		super(message);
		this.expired = expired;
	}
}

export interface UploadItem {
	key: string;
	file: File;
	state: "waiting" | "uploading" | "ready" | "failed";
	sentBytes: number;
	/** Set once the server knows the file. */
	fileId: string | undefined;
	error: string | undefined;
}

const PARTS_AT_ONCE = 4;
const FILES_AT_ONCE = 4;
const PART_TRIES = 6;
const BACKOFF_MS = 1_000;
const BACKOFF_MS_MAX = 20_000;
/** Progress arrives many times a second; the page is drawn at most this often. */
const REDRAW_MS = 100;

const backoff = (tries: number) =>
	Math.min(BACKOFF_MS * 2 ** tries, BACKOFF_MS_MAX) * (0.5 + Math.random() / 2);

/** Lets a fixed number of jobs run at once, in the order they asked. */
class Slots {
	#free: number;
	readonly #waiting: (() => void)[] = [];

	constructor(count: number) {
		this.#free = count;
	}

	async run<T>(job: () => Promise<T>): Promise<T> {
		if (this.#free > 0) this.#free -= 1;
		else await new Promise<void>((resolve) => this.#waiting.push(resolve));

		try {
			return await job();
		} finally {
			const next = this.#waiting.shift();
			// Handed over, not freed, so that nobody can slip in between.
			if (next) next();
			else this.#free += 1;
		}
	}
}

/** Sends files in parts, straight to storage. Lives outside React, so uploads go on. */
export class Uploads {
	readonly #deps: UploadDeps;
	readonly #parts = new Slots(PARTS_AT_ONCE);
	readonly #files = new Slots(FILES_AT_ONCE);
	readonly #aborts = new Map<string, AbortController>();
	readonly #listeners = new Set<() => void>();
	#items: readonly UploadItem[] = [];
	#redraw: ReturnType<typeof setTimeout> | undefined;
	#lastKey = 0;

	constructor(deps: UploadDeps) {
		this.#deps = deps;
	}

	readonly subscribe = (listener: () => void) => {
		this.#listeners.add(listener);

		return () => this.#listeners.delete(listener);
	};

	readonly items = (): readonly UploadItem[] => this.#items;

	add(files: readonly File[]): void {
		const added = files.map((file): UploadItem => {
			this.#lastKey += 1;

			return {
				key: `file-${this.#lastKey}`,
				file,
				state: "waiting",
				sentBytes: 0,
				fileId: undefined,
				error: undefined,
			};
		});
		this.#items = [...this.#items, ...added];
		this.#announce();
		for (const { key, file } of added) void this.#upload(key, file);
	}

	/** Stops it at once. Returns the server's id, so that the caller can delete the rest. */
	remove(key: string): string | undefined {
		const item = this.#items.find((one) => one.key === key);
		this.#aborts.get(key)?.abort();
		this.#items = this.#items.filter((one) => one.key !== key);
		if (item) this.#deps.saved.forget(item.file);
		this.#announce();

		return item?.fileId;
	}

	retry(key: string): void {
		const item = this.#items.find((one) => one.key === key && one.state === "failed");
		if (!item) return;

		this.#change(key, { state: "waiting", error: undefined });
		void this.#upload(key, item.file);
	}

	/** Resolves when nothing is waiting or on its way any more. */
	settled(): Promise<void> {
		const isBusy = () =>
			this.#items.some(({ state }) => state === "waiting" || state === "uploading");

		return new Promise((resolve) => {
			if (!isBusy()) return resolve();

			const stop = this.subscribe(() => {
				if (isBusy()) return;
				stop();
				resolve();
			});
		});
	}

	#announce(): void {
		clearTimeout(this.#redraw);
		this.#redraw = undefined;
		for (const listener of [...this.#listeners]) listener();
	}

	#change(key: string, patch: Partial<UploadItem>): void {
		this.#items = this.#items.map((item) => (item.key === key ? { ...item, ...patch } : item));
		if (patch.state) this.#announce();
		else this.#redraw ??= setTimeout(() => this.#announce(), REDRAW_MS);
	}

	async #upload(key: string, file: File): Promise<void> {
		const abort = new AbortController();
		this.#aborts.set(key, abort);

		try {
			await this.#files.run(async () => {
				if (abort.signal.aborted) return;

				this.#change(key, { state: "uploading", sentBytes: 0 });
				await this.#send(key, file, abort.signal);
				this.#change(key, { state: "ready", sentBytes: file.size });
			});
		} catch (error) {
			if (!abort.signal.aborted || abort.signal.reason === error) {
				this.#change(key, {
					state: "failed",
					error: this.#deps.describe(error),
				});
			}
		} finally {
			this.#aborts.delete(key);
		}
	}

	async #ticket(file: File): Promise<Ticket> {
		const { saved, create, resume } = this.#deps;
		const known = saved.find(file);

		if (known) {
			try {
				return await resume(known);
			} catch {
				// Finished, expired or somebody else's by now: start from the beginning.
				saved.forget(file);
			}
		}

		return create({ name: file.name, size: file.size });
	}

	async #send(key: string, file: File, signal: AbortSignal): Promise<void> {
		const { saved, complete } = this.#deps;
		const ticket = await this.#ticket(file);
		signal.throwIfAborted();
		saved.keep(file, ticket.id);
		this.#change(key, { fileId: ticket.id });

		const urls = new FreshUrls(ticket, () => this.#deps.resume(ticket.id));
		const missingBytes = ticket.parts.reduce((sum, part) => sum + part.size, 0);
		const sent = new Map<number, number>();
		const progress = (number: number, bytes: number) => {
			sent.set(number, bytes);
			const sentNow = [...sent.values()].reduce((sum, value) => sum + value, 0);
			this.#change(key, { sentBytes: file.size - missingBytes + sentNow });
		};
		// One part that cannot be sent stops the others of the same file.
		const stop = new AbortController();
		const both = AbortSignal.any([signal, stop.signal]);
		const parts = await Promise.all(
			ticket.parts.map((part) =>
				this.#parts
					.run(() => {
						const start = (part.number - 1) * ticket.partBytes;
						const bytes = file.slice(start, start + part.size);

						return this.#sendPart(
							part.number,
							bytes,
							urls,
							(n) => progress(part.number, n),
							both,
						);
					})
					.catch((error: unknown) => {
						stop.abort();
						throw error;
					}),
			),
		);
		signal.throwIfAborted();
		await complete(
			ticket.id,
			[...(ticket.done ?? []), ...parts].sort((a, b) => a.number - b.number),
		);
		saved.forget(file);
	}

	async #sendPart(
		number: number,
		bytes: Blob,
		urls: FreshUrls,
		onProgress: (sent: number) => void,
		signal: AbortSignal,
	): Promise<Part> {
		for (let tries = 0; ; tries++) {
			signal.throwIfAborted();
			const url = await urls.of(number);

			try {
				const etag = await this.#deps.putPart(url, bytes, onProgress, signal);
				onProgress(bytes.size);

				return { number, etag };
			} catch (error) {
				signal.throwIfAborted();
				if (!(error instanceof PartError) || tries + 1 >= PART_TRIES) throw error;

				onProgress(0);
				if (error.expired) urls.expire(url);
				await this.#deps.wait(backoff(tries), signal);
			}
		}
	}
}

/** Signed URLs work for an hour. All parts of a file share one request for new ones. */
class FreshUrls {
	readonly #renew: () => Promise<Ticket>;
	#urls: Promise<Map<number, string>>;

	constructor(ticket: Ticket, renew: () => Promise<Ticket>) {
		this.#renew = renew;
		this.#urls = Promise.resolve(byNumber(ticket));
	}

	async of(number: number): Promise<string> {
		const url = (await this.#urls).get(number);
		if (!url)
			throw new Error(
				"The upload could not continue because of a problem on the server. Try again.",
			);

		return url;
	}

	expire(url: string): void {
		const old = this.#urls;
		this.#urls = old.then(async (urls) =>
			[...urls.values()].includes(url) ? byNumber(await this.#renew()) : urls,
		);
		// Handled by whoever asks for a URL next.
		this.#urls.catch(() => {});
	}
}

const byNumber = ({ parts }: Ticket) => new Map(parts.map(({ number, url }) => [number, url]));
