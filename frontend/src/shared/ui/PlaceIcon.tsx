/** Drawn from the comb cell. Always beside the word, never instead of it. */
const SHAPES = {
	convert: "M5.5 1.5h9L19 9l-4.5 7.5h-9L1 9zM10 5v7M7 9l3 3 3-3",
	history: "M5.5 1.5h9L19 9l-4.5 7.5h-9L1 9zM10 5v4.5h3.5",
	department: "M4 1h5l2.5 4L9 9H4L1.5 5zM11.5 9h5L19 13l-2.5 4h-5L9 13z",
	account: "M7 1.5h6l3 4-3 4H7l-3-4zM2 17c1.5-3.5 4-4.5 8-4.5s6.5 1 8 4.5",
	overview: "M2 2h7v6H2zM12 2h6v6h-6zM2 11h7v5H2zM12 11h6v5h-6z",
	usage: "M2 17h16M4.5 14V9M10 14V2M15.5 14V6",
	people: "M4.5 2h4l2 3-2 3h-4l-2-3zM1 16c.5-3 2-4.5 5.5-4.5S11.5 13 12 16M12.5 2.5h2.5l2 2.5-2 2.5h-2M14.5 11.5c2.5 0 4 1.5 4.5 4.5",
	roles: "M10 1l7 2.5v5c0 4-3 6.5-7 8.5-4-2-7-4.5-7-8.5v-5zM7 8.5l2.2 2.2L13 6.5",
	queues: "M2 3h16M2 9h11M2 15h6",
	conversions: "M3 6h12M11.5 2.5L15 6l-3.5 3.5M17 13H5M8.5 9.5L5 13l3.5 3.5",
	approvals: "M5.5 1.5h9L19 9l-4.5 7.5h-9L1 9zM6.5 9.2L9 11.7 13.7 6.5",
	audit: "M4 1h9l3 3v13H4zM7 6h6M7 9.5h6M7 13h4",
	settings: "M2 4h9M15 4h3M2 9h2M8 9h10M2 14h9M15 14h3M11 2v4h4V2zM4 7v4h4V7zM11 12v4h4v-4z",
} as const;
export type IconName = keyof typeof SHAPES;

export function PlaceIcon({ name }: { name: IconName }) {
	return (
		<svg viewBox="0 0 20 18" width="20" height="18" aria-hidden="true">
			<path d={SHAPES[name]} />
		</svg>
	);
}

/** At the end of a row or link that leads to another page. */
export const Chevron = () => (
	<svg viewBox="0 0 10 16" width="10" height="16" aria-hidden="true">
		<path d="M2 2l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2" />
	</svg>
);
