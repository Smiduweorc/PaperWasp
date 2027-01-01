import { useCallback, useState } from "react";

/** The width in pixels, so that text in a drawing keeps its size at every width. */
export function useWidth(): [(element: Element | null) => (() => void) | undefined, number] {
	const [width, setWidth] = useState(0);
	const measure = useCallback((element: Element | null) => {
		if (!element) return undefined;

		const observer = new ResizeObserver(([entry]) => {
			if (entry) setWidth(Math.floor(entry.contentRect.width));
		});
		observer.observe(element);

		return () => observer.disconnect();
	}, []);

	return [measure, width];
}
