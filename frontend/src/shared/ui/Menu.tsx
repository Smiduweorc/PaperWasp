import { type KeyboardEvent, type ReactNode, useId, useRef } from "react";
import buttonStyles from "./Button.module.css";
import styles from "./Menu.module.css";

/** The rare and the destructive actions of one thing. The browser closes it by itself. */
export function Menu({ label, children }: { label: string; children: ReactNode }) {
	const id = useId();
	const list = useRef<HTMLDivElement>(null);

	const move = (event: KeyboardEvent) => {
		const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
		if (!step) return;

		event.preventDefault();
		const items = [...(list.current?.querySelectorAll<HTMLElement>("button, a") ?? [])];
		const at = items.indexOf(document.activeElement as HTMLElement);
		items.at((at + step) % items.length)?.focus();
	};

	return (
		<>
			<button
				type="button"
				popoverTarget={id}
				className={`${buttonStyles.button} ${buttonStyles.quiet} ${styles.trigger}`}
				aria-label={label}
			>
				<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
					<circle cx="4" cy="10" r="1.75" />
					<circle cx="10" cy="10" r="1.75" />
					<circle cx="16" cy="10" r="1.75" />
				</svg>
			</button>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: the arrow keys only add to Tab. */}
			<div
				ref={list}
				id={id}
				popover="auto"
				className={styles.list}
				onKeyDown={move}
				onClickCapture={() => list.current?.hidePopover()}
			>
				{children}
			</div>
		</>
	);
}

interface ItemProps {
	onClick: () => void;
	danger?: boolean;
	children: ReactNode;
}

export function MenuItem({ onClick, danger = false, children }: ItemProps) {
	return (
		<button
			type="button"
			className={danger ? styles.dangerItem : styles.item}
			onClick={onClick}
		>
			{children}
		</button>
	);
}

/** For links in a menu. */
export const menuItemClass = styles.item ?? "";
