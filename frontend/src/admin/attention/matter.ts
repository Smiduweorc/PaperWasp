import type { ReactNode } from "react";
import type { CellState } from "../../shared/ui/Cell";

export interface Matter {
	key: string;
	cell: CellState;
	title: ReactNode;
	detail: ReactNode;
	/** Nothing to open, for somebody who may not see it. */
	isText?: boolean;
}
