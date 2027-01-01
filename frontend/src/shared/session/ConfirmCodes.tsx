import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { client } from "../api/client";
import { setConfirmationDialog } from "../api/confirmation";
import { describeError } from "../api/errors";
import { Button } from "../ui/Button";
import { Dialog, DialogActions } from "../ui/Dialog";
import { Loaded, Notice, Problem } from "../ui/States";
import { CodeField } from "./CodeField";
import { meQuery } from "./session";

type Method = "email" | "authenticator";

async function prove(method: Method, code: string, challengeId?: string): Promise<void> {
	const id = challengeId ?? (await client.account.startConfirm.mutate({ method })).challengeId;
	await client.account.finishConfirm.mutate({ challengeId: id, code: code.trim() });
}

interface FormProps {
	hasAuthenticator: boolean;
	onDone: (confirmed: boolean) => void;
}

/** Sends a code as soon as the form opens. */
function useMailedCode() {
	const send = useMutation({
		mutationFn: () => client.account.startConfirm.mutate({ method: "email" }),
	});
	const wasSent = useRef(false);

	useEffect(() => {
		// Development mounts twice, and every email counts against a limit.
		if (!wasSent.current) send.mutate();
		wasSent.current = true;
	}, [send.mutate]);

	return send;
}

/** Each code is sent on its own, so a wrong one does not cost the other. */
function CodesForm({ hasAuthenticator, onDone }: FormProps) {
	const [codes, setCodes] = useState({ email: "", authenticator: "" });
	const [accepted, setAccepted] = useState({ email: false, authenticator: !hasAuthenticator });
	const send = useMailedCode();
	const confirm = useMutation({
		mutationFn: async () => {
			if (!accepted.email) {
				await prove("email", codes.email, send.data?.challengeId);
				setAccepted((old) => ({ ...old, email: true }));
			}
			if (!accepted.authenticator) {
				await prove("authenticator", codes.authenticator);
				setAccepted((old) => ({ ...old, authenticator: true }));
			}
		},
		onSuccess: () => onDone(true),
	});
	const error = confirm.error ? describeError(confirm.error) : undefined;

	return (
		<form
			className="stack"
			onSubmit={(event) => {
				event.preventDefault();
				confirm.mutate();
			}}
		>
			{accepted.email && hasAuthenticator ? (
				<p>Email code accepted.</p>
			) : (
				<CodeField
					kind="email"
					value={codes.email}
					onChange={(email) => setCodes((old) => ({ ...old, email }))}
					hint="8 digits. We just sent it to you."
					error={error}
					autoFocus
				/>
			)}
			{hasAuthenticator && (
				<CodeField
					kind="authenticator"
					value={codes.authenticator}
					onChange={(authenticator) => setCodes((old) => ({ ...old, authenticator }))}
					error={accepted.email ? error : undefined}
				/>
			)}
			<Problem error={send.error} />
			<DialogActions>
				<Button kind="primary" type="submit" busy={confirm.isPending || send.isPending}>
					Confirm
				</Button>
				<Button onClick={() => onDone(false)}>Cancel</Button>
				{send.isSuccess && !accepted.email && (
					<Button kind="quiet" onClick={() => send.mutate()}>
						Send a new code
					</Button>
				)}
			</DialogActions>
		</form>
	);
}

/**
 * Asks for the codes again before something sensitive, then lets the refused call go on.
 * `authenticatorLink` is for the admin panel, where most of it needs both kinds.
 */
export function ConfirmCodes({ authenticatorLink }: { authenticatorLink?: ReactNode }) {
	const [answer, setAnswer] = useState<((confirmed: boolean) => void) | null>(null);
	const me = useQuery({ ...meQuery, enabled: answer !== null });

	useEffect(() => {
		setConfirmationDialog(() => new Promise((resolve) => setAnswer(() => resolve)));

		return () => setConfirmationDialog(undefined);
	}, []);

	const done = useCallback(
		(confirmed: boolean) => {
			answer?.(confirmed);
			setAnswer(null);
		},
		[answer],
	);

	if (!answer) return null;

	return (
		<Dialog title="Confirm it's you" asksForCodes onClose={() => done(false)}>
			<Loaded query={me} what="your account">
				{(data) =>
					authenticatorLink && !data?.hasAuthenticator ? (
						<Notice tone="care">
							<p>
								This also needs a code from an authenticator app. You have not set
								one up yet.
							</p>
							{/* biome-ignore lint/a11y/useKeyWithClickEvents: Enter on the link is a click too. */}
							<p onClick={() => done(false)}>{authenticatorLink}</p>
						</Notice>
					) : (
						<CodesForm
							hasAuthenticator={data?.hasAuthenticator ?? false}
							onDone={done}
						/>
					)
				}
			</Loaded>
		</Dialog>
	);
}
