const STEPS = [1, 2, 5, 10];

/** Round numbers from 0 to at least `max`. Sizes count in 1024s, everything else in 10s. */
export function ticks(max: number, { bytes = false, about = 3 } = {}): number[] {
	if (max <= 0) return [0];

	const unit = bytes ? 1024 ** Math.max(0, Math.floor(Math.log2(max) / 10)) : 1;
	const wanted = max / unit / about;
	const power = 10 ** Math.floor(Math.log10(wanted));
	const nice = (STEPS.find((step) => step * power >= wanted) ?? 10) * power;
	// Conversions and files come whole.
	const step = bytes ? nice : Math.max(1, nice);
	const count = Math.ceil(max / unit / step - 1e-9);

	return Array.from({ length: count + 1 }, (_, index) =>
		Number((index * step * unit).toPrecision(12)),
	);
}

/** Which of `count` places on the axis get a label, when each needs `width` pixels. */
export function labelledPlaces(count: number, plotWidth: number, width: number): number[] {
	const every = Math.max(1, Math.ceil(count / Math.max(1, Math.floor(plotWidth / width))));

	return Array.from({ length: Math.ceil(count / every) }, (_, index) => index * every);
}

/** "12% more", for a figure beside the same one of the period before. */
export function describeChange(now: number, before: number): string {
	if (before === 0) return now === 0 ? "also 0 before" : "0 in the period before";

	const change = Math.round((now / before - 1) * 100);
	if (change === 0) return "about the same as before";

	return `${Math.abs(change)}% ${change > 0 ? "more" : "less"} than before`;
}
