/** Connects a refused call, deep in the API client, to the dialog that asks for the codes. */
type Ask = () => Promise<boolean>;

let ask: Ask | undefined;
let open: Promise<boolean> | undefined;

/** The dialog registers itself while it is mounted. */
export function setConfirmationDialog(dialog: Ask | undefined): void {
	ask = dialog;
}

/** Calls that are refused together share one dialog. */
export function requestConfirmation(): Promise<boolean> {
	open ??= (ask?.() ?? Promise.resolve(false)).finally(() => {
		open = undefined;
	});

	return open;
}
