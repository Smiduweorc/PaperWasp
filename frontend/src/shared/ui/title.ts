import { useEffect } from "react";

const PRODUCT = "PaperWasp";
/** The page, then the tab inside it or the open record: the deepest one names the window. */
const levels: (string | undefined)[] = [];

export function useTitle(title: string, level: number): void {
	useEffect(() => {
		const show = () => {
			const deepest = levels.filter(Boolean).at(-1);
			document.title = deepest ? `${deepest} - ${PRODUCT}` : PRODUCT;
		};
		levels[level] = title;
		show();

		return () => {
			levels[level] = undefined;
			show();
		};
	}, [title, level]);
}
