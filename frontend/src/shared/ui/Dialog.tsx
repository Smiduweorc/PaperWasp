import { type ReactNode, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { Button } from "./Button";
import styles from "./Dialog.module.css";

interface Props {
	title: string;
	onClose: () => void;
	/** The dialog that asks for codes, for which every other one steps aside. */
	asksForCodes?: boolean;
	children: ReactNode;
}

/**
 * Mounted means open. The browser keeps the focus inside and gives it back afterwards.
 * It hangs on the body, because Chromium stops the submit event of a form inside another
 * form: React would never hear of it, and the browser would load the page again.
 */
export function Dialog({ title, onClose, asksForCodes, children }: Props) {
	const dialog = useRef<HTMLDialogElement>(null);
	const titleId = useId();

	useEffect(() => {
		const element = dialog.current;
		element?.showModal();
		// The browser would start at the button that closes it.
		element?.querySelector<HTMLElement>("input, select, textarea")?.focus();
		if (asksForCodes) document.documentElement.dataset.confirming = "";

		return () => {
			element?.close();
			if (asksForCodes) delete document.documentElement.dataset.confirming;
		};
	}, [asksForCodes]);

	return createPortal(
		<dialog
			ref={dialog}
			className={styles.dialog}
			aria-labelledby={titleId}
			data-codes={asksForCodes ? "" : undefined}
			onCancel={(event) => {
				event.preventDefault();
				onClose();
			}}
			// React would still pass it on to a form around the dialog.
			onSubmit={(event) => event.stopPropagation()}
		>
			<div className={styles.head}>
				<h2 id={titleId}>{title}</h2>
				<Button kind="quiet" aria-label="Close" onClick={onClose}>
					<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
						<path d="M4 4l12 12M16 4L4 16" stroke="currentColor" strokeWidth="2" />
					</svg>
				</Button>
			</div>
			<div className={styles.body}>{children}</div>
		</dialog>,
		document.body,
	);
}

/** The buttons under a form in a dialog. The way out comes last, next to the thumb. */
export function DialogActions({ children }: { children: ReactNode }) {
	return <div className={styles.actions}>{children}</div>;
}
