import { useSyncExternalStore } from "react";

export interface Store<T> {
	get: () => T;
	set: (patch: Partial<T>) => void;
	subscribe: (listener: () => void) => () => void;
}

/** For state that has to outlive a page, such as files on their way. */
export function createStore<T extends object>(initial: T): Store<T> {
	let state = initial;
	const listeners = new Set<() => void>();

	return {
		get: () => state,
		set(patch) {
			state = { ...state, ...patch };
			for (const listener of [...listeners]) listener();
		},
		subscribe(listener) {
			listeners.add(listener);

			return () => listeners.delete(listener);
		},
	};
}

export const useStore = <T extends object>(store: Store<T>): T =>
	useSyncExternalStore(store.subscribe, store.get);
