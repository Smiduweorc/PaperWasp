import type { Archive, ArchivedFile } from "../archive";

/** Stands in for the locked bucket. Tests change `files` as only a broken lock could. */
export class MemoryArchive implements Archive {
	readonly files = new Map<string, ArchivedFile>();

	get = async (name: string) => this.files.get(name);

	async put(name: string, text: string): Promise<boolean> {
		if (this.files.has(name)) return false;

		// Old enough not to count as being written right now.
		this.files.set(name, { text, storedAt: new Date(Date.now() - 3_600_000), locked: true });

		return true;
	}
}
