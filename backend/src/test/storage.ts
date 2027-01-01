import { type Audience, type Part, partSizes, type Storage } from "../lib/storage";

/** Storage in memory. `put` stands in for the client that uploads with the signed URLs. */
export class MemoryStorage implements Storage {
	readonly objects = new Map<string, Uint8Array>();
	readonly uploads = new Map<string, { key: string; body?: Uint8Array }>();
	broken = false;
	#next = 1;

	#check() {
		if (this.broken) throw new Error("storage is down");
	}

	put(uploadId: string, body: Uint8Array) {
		const upload = this.uploads.get(uploadId);
		if (!upload) throw new Error("no such upload");
		upload.body = body;
	}

	/** Fills the newest upload, as a client with its URLs would. */
	putLatest(body: Uint8Array) {
		this.put([...this.uploads.keys()].at(-1) ?? "", body);
	}

	async startUpload(key: string) {
		this.#check();
		const id = `upload-${this.#next++}`;
		this.uploads.set(id, { key });

		return id;
	}

	async partUrls(audience: Audience, key: string, uploadId: string, size: number) {
		return partSizes(size).map((bytes, index) => ({
			number: index + 1,
			size: bytes,
			url: `http://${audience}.test/${key}?uploadId=${uploadId}&part=${index + 1}`,
		}));
	}

	async uploadedParts(_key: string, uploadId: string) {
		return this.uploads.get(uploadId)?.body ? [{ number: 1, etag: "x" }] : [];
	}

	async finishUpload(key: string, uploadId: string, _parts: readonly Part[]) {
		this.#check();
		const upload = this.uploads.get(uploadId);

		if (!upload && this.objects.has(key)) return;
		if (!upload?.body) throw new Error("nothing was uploaded");

		this.objects.set(key, upload.body);
		this.uploads.delete(uploadId);
	}

	async abortUpload(_key: string, uploadId: string) {
		this.#check();
		this.uploads.delete(uploadId);
	}

	size = async (key: string) => this.objects.get(key)?.length;
	firstBytes = async (key: string, count: number) =>
		(this.objects.get(key) ?? new Uint8Array()).slice(0, count);

	async downloadUrl(audience: Audience, key: string, fileName: string) {
		return `http://${audience}.test/${key}?name=${encodeURIComponent(fileName)}`;
	}

	async remove(key: string) {
		this.#check();
		this.objects.delete(key);
	}
}
