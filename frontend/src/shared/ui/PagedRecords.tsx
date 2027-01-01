import type { ReactNode } from "react";
import type { usePager } from "./listSearch";
import { Pager } from "./Pager";
import { Records } from "./Records";
import { type Answer, Loaded } from "./States";

interface Props<Row extends { id: string }> {
	query: Answer<Row[]>;
	pages: ReturnType<typeof usePager<Row>>;
	/** What is loaded, as in "the conversions". */
	what: string;
	/** What the rows are, as in "conversions". */
	rows: string;
	/** Read out before the list, with its order. */
	label: string;
	empty: ReactNode;
	/** Without the wasp, see States. */
	isPlain?: boolean;
	children: (row: Row, index: number) => ReactNode;
}

/** A list from the server with every state it can be in, and its pages. */
export function PagedRecords<Row extends { id: string }>(props: Props<Row>) {
	const { query, pages, what, rows, label, empty, isPlain = false, children } = props;

	return (
		<Loaded query={query} what={what} isPage={!isPlain}>
			{(all) =>
				all.length === 0 ? (
					empty
				) : (
					<div>
						<Records label={label}>{pages.shown.map(children)}</Records>
						<Pager pages={pages} what={rows} />
					</div>
				)
			}
		</Loaded>
	);
}
