import { type ReactNode, useId, useState } from "react";
import { Button } from "../ui/Button";
import { type Column, Table } from "../ui/Table";
import styles from "./Chart.module.css";

export interface ChartTable<Row> {
	columns: readonly Column<Row>[];
	rows: readonly Row[];
	keyOf: (row: Row) => string;
}

interface Props<Row> {
	title: string;
	/** What is shown while nothing is pointed at: the unit, or the legend. */
	note?: ReactNode;
	/** True when there is nothing to draw. */
	isEmpty: boolean;
	empty: string;
	table: ChartTable<Row>;
	children: ReactNode;
}

/** A title, the drawing, and the same numbers as a table. */
export function ChartFrame<Row>(props: Props<Row>) {
	const { title, note, isEmpty, empty, table, children } = props;
	const [asTable, setAsTable] = useState(false);
	const titleId = useId();

	return (
		<section className={styles.frame} aria-labelledby={titleId}>
			<header className={styles.head}>
				<h2 id={titleId} className={styles.title}>
					{title}
				</h2>
				{!isEmpty && (
					<Button
						kind="quiet"
						aria-label={`Show ${asTable ? "as chart" : "as table"}: ${title}`}
						onClick={() => setAsTable(!asTable)}
					>
						Show as {asTable ? "chart" : "table"}
					</Button>
				)}
			</header>
			{isEmpty ? (
				<p className="muted">{empty}</p>
			) : asTable ? (
				<Table caption={title} {...table} />
			) : (
				<>
					{note && <div className={styles.note}>{note}</div>}
					{children}
				</>
			)}
		</section>
	);
}

export function Legend({ items }: { items: readonly { name: string; isBad?: boolean }[] }) {
	return (
		<ul className={styles.legend}>
			{items.map(({ name, isBad }) => (
				<li key={name}>
					<svg width="12" height="12" aria-hidden="true">
						<rect
							width="12"
							height="12"
							rx="2"
							className={isBad ? styles.bad : styles.good}
						/>
					</svg>
					{name}
				</li>
			))}
		</ul>
	);
}
