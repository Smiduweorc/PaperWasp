import type { ReactNode } from "react";
import styles from "./Table.module.css";

export interface Column<Row> {
	name: string;
	/** Numbers stand under each other at the end of the column. */
	isNumber?: boolean;
	/** Holds sentences, so it keeps room for some words in a line. */
	isText?: boolean;
	cell: (row: Row) => ReactNode;
	/** Set on a column the list can be sorted by. */
	sort?: { isActive: boolean; onSort: () => void };
}

interface Props<Row> {
	caption: string;
	columns: readonly Column<Row>[];
	rows: readonly Row[];
	keyOf: (row: Row) => string;
}

/** For comparing numbers. Scrolls sideways by itself where the screen is too narrow. */
export function Table<Row>({ caption, columns, rows, keyOf }: Props<Row>) {
	return (
		// biome-ignore lint/a11y/useSemanticElements: a fieldset is for fields, not for a table.
		// biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls has to take the focus.
		<div className={styles.scroll} role="group" aria-label={caption} tabIndex={0}>
			<table className={styles.table}>
				<caption className="visually-hidden">{caption}</caption>
				<thead>
					<tr>
						{columns.map(({ name, isNumber, sort }) => (
							<th
								key={name}
								scope="col"
								className={isNumber ? styles.number : undefined}
								aria-sort={sort?.isActive ? "descending" : undefined}
							>
								{sort ? (
									<button type="button" onClick={sort.onSort}>
										{name}
										<span aria-hidden="true">
											{sort.isActive ? " \u2193" : " \u2195"}
										</span>
									</button>
								) : (
									name
								)}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{rows.map((row) => (
						<tr key={keyOf(row)}>
							{columns.map(({ name, isNumber, isText, cell }) => (
								<td
									key={name}
									className={
										isNumber ? styles.number : isText ? styles.text : undefined
									}
								>
									{cell(row)}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}
