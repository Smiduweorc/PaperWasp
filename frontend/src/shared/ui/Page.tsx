import { type ReactNode, useEffect, useRef } from "react";
import styles from "./Page.module.css";
import { useTitle } from "./title";

interface Props {
	/** The same words as the entry in the navigation. */
	title: string;
	/** The one main action of the page. */
	action?: ReactNode;
	children: ReactNode;
}

export function Page({ title, action, children }: Props) {
	const heading = useRef<HTMLHeadingElement>(null);
	useTitle(title, 0);

	useEffect(() => {
		// A screen reader is told about the new page; a field that took the focus keeps it.
		if (document.activeElement === document.body) heading.current?.focus();
	}, []);

	return (
		<div className="stack">
			<header className={styles.head}>
				<h1 ref={heading} tabIndex={-1}>
					{title}
				</h1>
				{action}
			</header>
			{children}
		</div>
	);
}

/** Links that look like tabs. Each has its own address. */
export function Tabs({ label, children }: { label: string; children: ReactNode }) {
	return (
		<nav className={styles.tabs} aria-label={label}>
			{children}
		</nav>
	);
}

export function Section({
	title,
	action,
	children,
}: {
	title: string;
	action?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section className="stack" aria-label={title}>
			<div className={styles.head}>
				<h2>{title}</h2>
				{action}
			</div>
			{children}
		</section>
	);
}
