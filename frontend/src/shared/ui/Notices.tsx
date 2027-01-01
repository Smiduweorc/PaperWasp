import { useEffect, useState, useSyncExternalStore } from "react";
import styles from "./Notices.module.css";
import { dismiss, type NoticeItem, noticeStore } from "./notices";

const SHOWN_MS = 8_000;

function Item({ id, text }: NoticeItem) {
	const [isHeld, hold] = useState(false);

	useEffect(() => {
		if (isHeld) return;

		const timer = setTimeout(() => dismiss(id), SHOWN_MS);

		return () => clearTimeout(timer);
	}, [id, isHeld]);

	return (
		<p className={styles.item} onMouseEnter={() => hold(true)} onMouseLeave={() => hold(false)}>
			{text}
		</p>
	);
}

/** What an action did, when the page alone does not show it. Never the only record. */
export function Notices() {
	const items = useSyncExternalStore(noticeStore.subscribe, noticeStore.read);

	return (
		<div role="status" className={styles.notices}>
			{items.map((item) => (
				<Item key={item.id} {...item} />
			))}
		</div>
	);
}
