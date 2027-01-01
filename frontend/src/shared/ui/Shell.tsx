import type { ReactNode } from "react";
import { Notices } from "./Notices";
import styles from "./Shell.module.css";

interface Props {
	name: string;
	/** Links to every place, the same ones in the same order at every width. */
	places: ReactNode;
	/** Between the name and the places, such as a search. */
	before?: ReactNode;
	/** A bar at the bottom suits up to five places; more go behind a button. */
	small: "bar" | "menu";
	children: ReactNode;
}

const MENU_ID = "places";

export function Shell({ name, places, before, small, children }: Props) {
	return (
		<div className={`${styles.shell} ${small === "bar" ? styles.withBar : styles.withMenu}`}>
			<a href="#main" className={styles.skip}>
				Skip to the page
			</a>
			<header className={styles.rail}>
				<div className={styles.brand}>
					<img src="/mark.svg" width="32" height="32" alt="" />
					<span className={styles.name}>{name}</span>
				</div>
				{before}
				{small === "menu" && (
					<button type="button" popoverTarget={MENU_ID} className={styles.menuButton}>
						Menu
					</button>
				)}
				{small === "menu" ? (
					<>
						<nav className={styles.places} aria-label="Main">
							{places}
						</nav>
						<div
							id={MENU_ID}
							popover="auto"
							className={styles.menu}
							onClickCapture={({ currentTarget, target }) => {
								if ((target as Element).closest("a")) currentTarget.hidePopover();
							}}
						>
							<nav aria-label="Main menu">{places}</nav>
						</div>
					</>
				) : (
					<nav className={styles.places} aria-label="Main">
						{places}
					</nav>
				)}
			</header>
			<main id="main" tabIndex={-1} className={styles.main}>
				{children}
			</main>
			<Notices />
		</div>
	);
}

export const placeClass = styles.place ?? "";
export const placeGroupClass = styles.group ?? "";
