import { type ReactNode, useState } from "react";
import { useAction } from "../useAction";
import { Button } from "./Button";
import { Dialog, DialogActions } from "./Dialog";
import { TextArea } from "./Field";
import { Problem } from "./States";

interface Props<Result> {
	title: string;
	/** Names the act, as in "Delete file". Never only "OK". */
	action: string;
	isDangerous?: boolean;
	/** Most acts of administration are recorded with a reason. */
	asksReason?: boolean;
	done?: string | ((result: Result) => string | undefined);
	run: (reason: string) => Promise<Result>;
	onDone?: (result: Result) => unknown;
	onClose: () => void;
	/** What will happen, or more fields. */
	children?: ReactNode;
}

export const REASON_MIN = 3;

/** Asks before something that cannot be undone, or that is recorded with a reason. */
export function ActionDialog<Result>(props: Props<Result>) {
	const { title, action, isDangerous, asksReason, done, run, onDone, onClose, children } = props;
	const [reason, setReason] = useState("");
	const act = useAction(run, {
		...(done && { done }),
		onDone: (result: Result) => {
			onClose();
			onDone?.(result);
		},
	});

	return (
		<Dialog title={title} onClose={onClose}>
			<form
				className="stack"
				onSubmit={(event) => {
					event.preventDefault();
					act.mutate(reason.trim());
				}}
			>
				{children}
				{asksReason && (
					<TextArea
						label="Reason"
						hint="Recorded in the audit trail."
						required
						minLength={REASON_MIN}
						maxLength={500}
						rows={2}
						value={reason}
						onChange={({ target }) => setReason(target.value)}
					/>
				)}
				<Problem error={act.error} />
				<DialogActions>
					<Button
						kind={isDangerous ? "danger" : "primary"}
						type="submit"
						busy={act.isPending}
					>
						{action}
					</Button>
					<Button onClick={onClose}>Cancel</Button>
				</DialogActions>
			</form>
		</Dialog>
	);
}
