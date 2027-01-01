import { count } from "../format";
import { Button } from "./Button";
import { LeaveGuard } from "./LeaveGuard";
import styles from "./SaveBar.module.css";

interface Props {
	/** How many. Nothing is shown for none. */
	changes: number;
	/** What changes, in a few words, where that can be said. */
	summary?: string;
	/** Left out inside a form, which the button then sends, so that its fields are checked. */
	onSave?: () => void;
	onUndo: () => void;
}

/** Stays in sight below a long list, so that nobody leaves without saving. */
export function SaveBar({ changes, summary, onSave, onUndo }: Props) {
	if (changes === 0) return null;

	return (
		<section className={styles.bar} aria-label="Changes not saved yet">
			<p role="status">
				<span className="strong">{count(changes, "change")} not saved</span>
				{summary && <span className={styles.summary}>{summary}</span>}
			</p>
			<Button onClick={onUndo}>Undo</Button>
			<LeaveGuard changes={changes} />
			<Button kind="primary" type={onSave ? "button" : "submit"} onClick={onSave}>
				Save changes
			</Button>
		</section>
	);
}
