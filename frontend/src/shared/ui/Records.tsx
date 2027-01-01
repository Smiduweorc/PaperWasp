import type { HTMLAttributes, ReactNode } from "react";
import { Chevron } from "./PlaceIcon";
import styles from "./Records.module.css";

/** Every list of things that can be opened. `label` says what is listed. */
export function Records({ label, children }: { label: string; children: ReactNode }) {
	return (
		<ul className={styles.records} aria-label={label}>
			{children}
		</ul>
	);
}

interface RecordProps extends Omit<HTMLAttributes<HTMLLIElement>, "title"> {
	mark?: ReactNode;
	/** A link with the class `recordLink` makes the whole row lead there. */
	title: ReactNode;
	detail?: ReactNode;
	/** Short facts at the end of the row; under the title where there is no room. */
	facts?: ReactNode;
	actions?: ReactNode;
	/** Shows an arrow, where a row does not look like something to open. */
	hasArrow?: boolean;
}

export function RecordRow(props: RecordProps) {
	const { mark, title, detail, facts, actions, hasArrow, className = "", ...rest } = props;

	return (
		<li {...rest} className={`${styles.record} ${className}`}>
			{mark && <span className={styles.mark}>{mark}</span>}
			<div className={styles.main}>
				<div className={styles.title}>{title}</div>
				{detail && <div className={styles.detail}>{detail}</div>}
			</div>
			{facts && <div className={styles.facts}>{facts}</div>}
			{actions && <div className={styles.actions}>{actions}</div>}
			{hasArrow && <Chevron />}
		</li>
	);
}

export const recordLink = styles.link ?? "";
