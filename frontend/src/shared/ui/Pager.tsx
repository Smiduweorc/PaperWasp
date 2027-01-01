import { formatNumber } from "../format";
import { Button } from "./Button";
import { SelectField } from "./Field";
import { PAGE_SIZES, type usePager } from "./listSearch";
import styles from "./Pager.module.css";

type Pages = Omit<ReturnType<typeof usePager>, "shown"> & { shown: readonly unknown[] };

/** Nothing when everything fits on one page of the smallest size. */
export function Pager({ pages, what }: { pages: Pages; what: string }) {
	const { shown, from, next, previous, isDeepLink, size } = pages;

	if (!next && !previous && shown.length <= PAGE_SIZES[0]) return null;

	const range =
		from === undefined
			? `${shown.length} ${what}`
			: `${formatNumber(from)} to ${formatNumber(from + shown.length - 1)}`;

	return (
		<nav className={styles.pager} aria-label={`Pages of ${what}`}>
			<span className="number muted">
				{shown.length === 0 ? "No more entries" : range}
				{next && ", more on the next page"}
			</span>
			<span className={styles.size}>
				<SelectField
					label="Rows on a page"
					labelHidden
					value={size}
					onChange={(event) => pages.setSize(Number(event.target.value))}
				>
					{PAGE_SIZES.map((value) => (
						<option key={value} value={value}>
							{value} a page
						</option>
					))}
				</SelectField>
			</span>
			<Button disabled={!previous} onClick={() => previous?.()}>
				{isDeepLink ? "First page" : "Previous"}
			</Button>
			<Button disabled={!next} onClick={() => next?.()}>
				Next
			</Button>
		</nav>
	);
}
