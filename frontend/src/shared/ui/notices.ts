export interface NoticeItem {
	id: number;
	text: string;
}

let items: readonly NoticeItem[] = [];
let lastId = 0;
const listeners = new Set<() => void>();

function set(next: readonly NoticeItem[]): void {
	items = next;
	for (const listener of listeners) listener();
}

export function notify(text: string): void {
	lastId += 1;
	// The newest is enough: each says what one action did.
	set([{ id: lastId, text }]);
}

export const dismiss = (id: number): void => set(items.filter((item) => item.id !== id));

export const noticeStore = {
	subscribe(listener: () => void) {
		listeners.add(listener);

		return () => listeners.delete(listener);
	},
	read: () => items,
};
