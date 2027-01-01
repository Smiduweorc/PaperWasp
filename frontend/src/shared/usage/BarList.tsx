import styles from "./Chart.module.css";

export interface Bar {
	name: string;
	value: number;
	text: string;
}

/** Ranked amounts. Every value is written out, so there is nothing to point at. */
export function BarList({ bars, isBad = false }: { bars: readonly Bar[]; isBad?: boolean }) {
	const highest = Math.max(1, ...bars.map(({ value }) => value));

	return (
		<ol className={styles.bars}>
			{bars.map(({ name, value, text }) => (
				<li key={name}>
					<span>{name}</span>
					<svg height="14" aria-hidden="true">
						<rect
							width={`${Math.max(0.5, (value / highest) * 100)}%`}
							height="14"
							rx="2"
							className={isBad ? styles.bad : styles.good}
						/>
					</svg>
					<span className="number">{text}</span>
				</li>
			))}
		</ol>
	);
}
