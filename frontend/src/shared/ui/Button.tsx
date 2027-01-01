import type { ButtonHTMLAttributes } from "react";
import styles from "./Button.module.css";

export type ButtonKind = "primary" | "plain" | "quiet" | "danger";

/** For links that start something and should look like it. */
export const buttonClass = (kind: ButtonKind = "plain"): string =>
	`${styles.button} ${styles[kind]}`;

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
	kind?: ButtonKind;
	/** Keeps the focus and the label, and ignores further clicks. */
	busy?: boolean;
}

export function Button({
	kind = "plain",
	busy = false,
	type = "button",
	className = "",
	onClick,
	...rest
}: Props) {
	return (
		<button
			{...rest}
			type={busy ? "button" : type}
			className={`${buttonClass(kind)} ${className}`}
			aria-disabled={busy || undefined}
			aria-busy={busy || undefined}
			onClick={busy ? undefined : onClick}
		/>
	);
}
