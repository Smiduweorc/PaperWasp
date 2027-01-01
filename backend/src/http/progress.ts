import type { Broker } from "../lib/queue";

/** Without a message from RabbitMQ, a stream looks for itself this often. */
export const POLL_MS = 5_000;

/** Wakes the live streams of a job when the worker gateway announces a change. */
export class ProgressHub {
	readonly #waiting = new Map<string, Set<() => void>>();

	async listenTo(broker: Broker): Promise<void> {
		await broker.onAnnouncement((jobId) => this.wake(jobId));
	}

	wake(jobId: string): void {
		const waiting = this.#waiting.get(jobId);
		this.#waiting.delete(jobId);
		for (const resolve of waiting ?? []) resolve();
	}

	/** Resolves on the next change, after POLL_MS, or when the client has gone. */
	next(jobId: string, signal: AbortSignal): Promise<void> {
		return new Promise((resolve) => {
			const done = () => {
				clearTimeout(timer);
				signal.removeEventListener("abort", done);
				const waiting = this.#waiting.get(jobId);
				waiting?.delete(done);
				if (waiting?.size === 0) this.#waiting.delete(jobId);
				resolve();
			};
			const timer = setTimeout(done, POLL_MS);
			signal.addEventListener("abort", done);
			const waiting = this.#waiting.get(jobId) ?? new Set();
			this.#waiting.set(jobId, waiting.add(done));
		});
	}
}
