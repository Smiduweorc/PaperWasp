import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { client } from "../api/client";
import { describeError } from "../api/errors";
import { Button } from "../ui/Button";
import { Check, Group, TextField } from "../ui/Field";
import { Notice, Problem } from "../ui/States";
import { CodeField, type CodeKind, isComplete } from "./CodeField";
import styles from "./SignIn.module.css";
import { forgetEverything } from "./session";

type Method = "email" | "authenticator";
const METHOD_KEY = "paperwasp.method";

const savedMethod = (): Method =>
	localStorage.getItem(METHOD_KEY) === "authenticator" ? "authenticator" : "email";

interface Started {
	email: string;
	method: Method;
	challengeId: string;
}

function AskEmail({ onStarted }: { onStarted: (started: Started) => void }) {
	const [method, setMethod] = useState(savedMethod);
	const start = useMutation({
		mutationFn: (email: string) => client.session.start.mutate({ email, method }),
		onSuccess: ({ challengeId }, email) => {
			localStorage.setItem(METHOD_KEY, method);
			onStarted({ email, method, challengeId });
		},
	});

	const submit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		start.mutate(String(new FormData(event.currentTarget).get("email")).trim());
	};

	return (
		<form className="form" onSubmit={submit}>
			<TextField
				label="Work email"
				name="email"
				type="email"
				autoComplete="username"
				maxLength={254}
				required
				autoFocus
			/>
			<Group legend="Sign in with">
				<Check
					type="radio"
					name="method"
					label="A code by email"
					checked={method === "email"}
					onChange={() => setMethod("email")}
				/>
				<Check
					type="radio"
					name="method"
					label="My authenticator app"
					checked={method === "authenticator"}
					onChange={() => setMethod("authenticator")}
				/>
			</Group>
			<Problem error={start.error} />
			<Button kind="primary" type="submit" busy={start.isPending}>
				Continue
			</Button>
		</form>
	);
}

interface AskCodeProps extends Started {
	onBack: () => void;
	onSignedIn: () => void;
}

const HINTS: Record<CodeKind, (email: string) => string> = {
	email: (email) =>
		`We sent 8 digits to ${email} if it has an account. The code works for 10 minutes.`,
	authenticator: () => "6 digits",
	recovery: () => "For example 1a2b3-c4d5e-6f7a8-b9c0d. Each code works once.",
};

function AskCode({ email, method, challengeId, onBack, onSignedIn }: AskCodeProps) {
	const [kind, setKind] = useState<CodeKind>(method);
	const [code, setCode] = useState("");
	const finish = useMutation({
		mutationFn: (typed: string) =>
			client.session.finish.mutate({ challengeId, code: typed.trim() }),
		onSuccess: async () => {
			await forgetEverything();
			onSignedIn();
		},
	});

	// A complete code needs no click. After a wrong one, the person decides when to send.
	const type = (typed: string) => {
		setCode(typed);
		if (!finish.error && !finish.isPending && isComplete(kind, typed)) finish.mutate(typed);
	};

	const change = (next: CodeKind) => {
		setKind(next);
		setCode("");
		finish.reset();
	};

	return (
		<form
			className="form"
			onSubmit={(event) => {
				event.preventDefault();
				finish.mutate(code);
			}}
		>
			<CodeField
				key={kind}
				kind={kind}
				value={code}
				onChange={type}
				hint={HINTS[kind](email)}
				error={finish.error ? describeError(finish.error) : undefined}
				autoFocus
			/>
			<Button kind="primary" type="submit" busy={finish.isPending}>
				Sign in
			</Button>
			<div className="row">
				<Button kind="quiet" onClick={onBack}>
					{method === "email" ? "Send a new code" : "Sign in another way"}
				</Button>
				{method === "authenticator" && (
					<Button
						kind="quiet"
						onClick={() => change(kind === "recovery" ? "authenticator" : "recovery")}
					>
						{kind === "recovery"
							? "Use the authenticator app"
							: "Lost your phone? Use a recovery code"}
					</Button>
				)}
			</div>
		</form>
	);
}

interface Props {
	title: string;
	/** Set when the session ended while the person was working. */
	hasEnded: boolean;
	onSignedIn: () => void;
}

export function SignIn({ title, hasEnded, onSignedIn }: Props) {
	const [started, setStarted] = useState<Started | null>(null);

	return (
		<main className={styles.page}>
			<div className={styles.picture}>
				<img src="/logo.png" width="441" height="592" alt="" />
			</div>
			<div className={styles.form}>
				<h1>
					<img src="/mark.svg" width="32" height="32" alt="" />
					{title}
				</h1>
				{hasEnded && !started && (
					<Notice tone="care">
						<p>Your session has ended. Sign in again to continue where you left off.</p>
					</Notice>
				)}
				{started ? (
					<AskCode {...started} onBack={() => setStarted(null)} onSignedIn={onSignedIn} />
				) : (
					<AskEmail onStarted={setStarted} />
				)}
			</div>
		</main>
	);
}
