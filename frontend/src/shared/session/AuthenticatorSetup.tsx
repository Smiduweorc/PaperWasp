import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { client } from "../api/client";
import { describeError } from "../api/errors";
import { Button } from "../ui/Button";
import { ShownOnce } from "../ui/Copy";
import { Problem } from "../ui/States";
import { useAction } from "../useAction";
import { CodeField, isComplete } from "./CodeField";
import { QrCode } from "./QrCode";
import { useMe } from "./session";

const inGroups = (secret: string) => secret.match(/.{1,4}/g)?.join(" ") ?? secret;

interface Setup {
	secret: string;
	uri: string;
}

function EnterFirstCode({ setup, onDone }: { setup: Setup; onDone: (codes: string[]) => void }) {
	const [code, setCode] = useState("");
	const finish = useAction(client.account.finishAuthenticator.mutate, {
		done: "Authenticator app added. You were signed out on your other devices.",
		onDone: ({ recoveryCodes }) => onDone(recoveryCodes),
	});

	return (
		<form
			className="form"
			onSubmit={(event) => {
				event.preventDefault();
				finish.mutate({ code: code.trim() });
			}}
		>
			<div className="stack-tight">
				<p>Scan this code with your authenticator app. Then enter the 6 digits it shows.</p>
				<QrCode text={setup.uri} label="QR code for your authenticator app" />
				<details>
					<summary>Can't scan it? Enter this key instead</summary>
					<p className="mono">{inGroups(setup.secret)}</p>
				</details>
			</div>
			<CodeField
				kind="authenticator"
				value={code}
				onChange={(typed) => {
					setCode(typed);
					if (!finish.error && !finish.isPending && isComplete("authenticator", typed)) {
						finish.mutate({ code: typed.trim() });
					}
				}}
				error={finish.error ? describeError(finish.error) : undefined}
				autoFocus
			/>
			<Button kind="primary" type="submit" busy={finish.isPending}>
				Add authenticator
			</Button>
		</form>
	);
}

/** Adding, replacing codes and removing. The server asks for fresh codes before each. */
export function Authenticator() {
	const { hasAuthenticator } = useMe();
	const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
	const start = useMutation({ mutationFn: () => client.account.startAuthenticator.mutate() });
	const renew = useAction(() => client.account.newRecoveryCodes.mutate(), {
		onDone: (result) => setRecoveryCodes(result.recoveryCodes),
	});
	const remove = useAction(() => client.account.removeAuthenticator.mutate(), {
		done: "Authenticator app removed. You were signed out on your other devices.",
		onDone: () => setRecoveryCodes(null),
	});

	if (recoveryCodes) {
		return (
			<div className="stack">
				<p>
					You can sign in with one of these codes if you lose your phone. Each code works
					once.
				</p>
				<ShownOnce what="your recovery codes" isMany text={recoveryCodes.join("\n")} />
				<div>
					<Button onClick={() => setRecoveryCodes(null)}>I saved my codes</Button>
				</div>
			</div>
		);
	}

	if (!hasAuthenticator && start.data) {
		return <EnterFirstCode setup={start.data} onDone={setRecoveryCodes} />;
	}

	return (
		<div className="stack-tight">
			<p>
				{hasAuthenticator
					? "Your authenticator app is set up. You can use it instead of an email code to sign in."
					: "Get sign-in codes from an app such as Aegis or 1Password instead of by email."}
			</p>
			<div className="row">
				{hasAuthenticator ? (
					<>
						<Button busy={renew.isPending} onClick={() => renew.mutate(undefined)}>
							New recovery codes
						</Button>
						<Button busy={remove.isPending} onClick={() => remove.mutate(undefined)}>
							Remove
						</Button>
					</>
				) : (
					<Button busy={start.isPending} onClick={() => start.mutate()}>
						Add authenticator
					</Button>
				)}
			</div>
			<Problem error={start.error ?? renew.error ?? remove.error} />
		</div>
	);
}
