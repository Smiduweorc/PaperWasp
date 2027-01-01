import { type ReactNode, useEffect, useRef } from "react";
import styles from "./Split.module.css";
import { useTitle } from "./title";

/** A list, and beside it the record that is open. On a small screen only one of them. */
export function Split({ list, detail }: { list: ReactNode; detail: ReactNode }) {
	return (
		<div className={detail ? styles.split : undefined}>
			<div className={styles.list}>{list}</div>
			{detail && <div className={styles.detail}>{detail}</div>}
		</div>
	);
}

/**
 * The open record. `back` is the link to the list, which small screens and screen readers
 * need. The heading gets the focus, because the page itself does not change.
 */
export function Detail({
	title,
	back,
	actions,
	children,
}: {
	title: string;
	back: ReactNode;
	actions?: ReactNode;
	children: ReactNode;
}) {
	const heading = useRef<HTMLHeadingElement>(null);
	useTitle(title, 1);

	useEffect(() => {
		heading.current?.focus({ preventScroll: true });
		// Where the list is hidden, its scroll position means nothing for this record.
		if (matchMedia("(max-width: 74.99rem)").matches) window.scrollTo(0, 0);
	}, []);

	return (
		<article className="stack">
			<div className={styles.back}>{back}</div>
			<header className="row">
				<h2 ref={heading} tabIndex={-1} className={styles.heading}>
					{title}
				</h2>
				{actions && <div className={styles.actions}>{actions}</div>}
			</header>
			{children}
		</article>
	);
}
