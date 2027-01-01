import styles from "./Wasp.module.css";

const CELL = "M8 0h16l8 14-8 14H8L0 14z";
/** Where each cell starts, from the left. */
const COLUMNS = [4, 29, 54, 79, 104, 129, 154];

/** Drawn after the logo. `line` is what it says: lowercase, short, never about an error. */
export function Wasp({ line }: { line?: string | undefined }) {
	return (
		<figure className={styles.wasp}>
			<svg viewBox="0 0 190 142" width="171" height="128" aria-hidden="true">
				<g className={styles.comb}>
					{COLUMNS.map((x, index) => (
						<path
							key={x}
							d={CELL}
							transform={`translate(${x} ${96 + (index % 2) * 14})`}
						/>
					))}
				</g>
				<path
					className={styles.legs}
					d="M76 70L62 80 58 94M84 73L82 86 74 95M92 70L106 82 110 94"
				/>
				<path className={styles.wing} d="M88 54C104 22 140 8 160 14c2 12-30 34-68 44z" />
				<path className={styles.vein} d="M100 48C116 34 134 24 150 20" />
				<path
					className={styles.body}
					d="M102 60C114 50 140 54 164 82 138 92 108 84 102 66z"
				/>
				<path
					className={styles.bands}
					d="M116 55.5C112 64 114 74 119 81M130 58C126 68 128 78 133 85M144 65C140 72 142 80 146 85.5M96 62l8 1"
				/>
				<ellipse className={styles.chest} cx="84" cy="61" rx="15" ry="12" />
				<path className={styles.collar} d="M76 55q8-6 16 0" />
				<path
					className={styles.body}
					d="M66 48c-8-1-16 5-16 14 0 5 4 11 9 11 6 0 13-8 13-15 0-5-2-9-6-10z"
				/>
				<path
					className={styles.feelers}
					d="M61 48C58 36 48 28 36 30M56 50C48 42 38 38 26 44"
				/>
				<ellipse
					className={styles.eye}
					cx="58"
					cy="57"
					rx="4"
					ry="5.5"
					transform="rotate(20 58 57)"
				/>
			</svg>
			{line && <figcaption>{line}</figcaption>}
		</figure>
	);
}
