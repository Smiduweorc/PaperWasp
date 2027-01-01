import type { ReactNode } from "react";
import { formatExact, formatMoment } from "../format";

/** The short form everywhere. The full one, with its time zone, is in the tooltip. */
export function Time({ at, children }: { at: string | Date; children?: ReactNode }) {
	const iso = new Date(at).toISOString();

	return (
		<time dateTime={iso} title={formatExact(iso)}>
			{children ?? formatMoment(iso)}
		</time>
	);
}
