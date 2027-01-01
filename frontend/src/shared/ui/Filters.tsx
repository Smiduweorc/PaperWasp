import type { ReactNode } from "react";
import styles from "./Filters.module.css";

/** Search and filters above a list, in the same place on every page. */
export function Filters({ children }: { children: ReactNode }) {
	return (
		<search className={styles.filters} aria-label="Narrow the list">
			{children}
		</search>
	);
}
