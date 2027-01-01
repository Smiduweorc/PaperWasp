import { useMutation, useQuery } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useState } from "react";
import { client, trpc } from "../api/client";
import { describeError } from "../api/errors";
import { Button } from "../ui/Button";
import { TextField } from "../ui/Field";
import { Page, Section } from "../ui/Page";
import { RecordRow, Records } from "../ui/Records";
import { Loaded, Problem } from "../ui/States";
import { ThemeChoice } from "../ui/Theme";
import { Time } from "../ui/Time";
import { useAction } from "../useAction";
import { Authenticator } from "./AuthenticatorSetup";
import { CodeField } from "./CodeField";
import { deviceName } from "./deviceName";
import { useMe } from "./session";

const fieldOf = (event: FormEvent<HTMLFormElement>, name: string): string => {
	event.preventDefault();

	return String(new FormData(event.currentTarget).get(name)).trim();
};

function Name() {
	const { name } = useMe();
	const save = useAction(client.account.changeName.mutate, { done: "Name saved." });

	return (
		<form
			className="stack-tight"
			onSubmit={(event) => save.mutate({ name: fieldOf(event, "name") })}
		>
			<div className="row row-end">
				<TextField
					key={name}
					label="Name"
					name="name"
					defaultValue={name}
					autoComplete="name"
					maxLength={100}
					required
				/>
				<Button type="submit" busy={save.isPending}>
					Save name
				</Button>
			</div>
			<Problem error={save.error} />
		</form>
	);
}

function NewEmailCode({
	email,
	challengeId,
	onDone,
}: {
	email: string;
	challengeId: string;
	onDone: () => void;
}) {
	const [code, setCode] = useState("");
	const finish = useAction(client.account.finishEmailChange.mutate, {
		done: "Email address changed. You were signed out on your other devices.",
		onDone: onDone,
	});

	return (
		<form
			className="stack-tight"
			onSubmit={(event) => {
				event.preventDefault();
				finish.mutate({ challengeId, code: code.trim() });
			}}
		>
			<CodeField
				kind="email"
				value={code}
				onChange={setCode}
				hint={`We sent it to ${email} to check that the address is yours.`}
				error={finish.error ? describeError(finish.error) : undefined}
				autoFocus
			/>
			<div className="row">
				<Button type="submit" busy={finish.isPending}>
					Change email
				</Button>
				<Button kind="quiet" onClick={onDone}>
					Keep the old address
				</Button>
			</div>
		</form>
	);
}

function Email() {
	const { email, signInChangesInPanel } = useMe();
	const start = useMutation({
		mutationFn: (input: { email: string }) => client.account.startEmailChange.mutate(input),
	});

	if (signInChangesInPanel) {
		return (
			<div>
				<p className="strong">Email</p>
				<p>{email}</p>
			</div>
		);
	}
	if (start.data) {
		return (
			<NewEmailCode
				email={start.variables.email}
				challengeId={start.data.challengeId}
				onDone={start.reset}
			/>
		);
	}

	return (
		<form
			className="stack-tight"
			onSubmit={(event) => {
				const typed = fieldOf(event, "email");
				if (typed.toLowerCase() !== email) start.mutate({ email: typed });
			}}
		>
			<div className="row row-end">
				<TextField
					key={email}
					label="Email"
					name="email"
					type="email"
					defaultValue={email}
					autoComplete="email"
					maxLength={254}
					required
				/>
				<Button type="submit" busy={start.isPending}>
					Change email
				</Button>
			</div>
			<Problem error={start.error} />
		</form>
	);
}

function Sessions() {
	const sessions = useQuery(trpc.account.sessions.queryOptions());
	const end = useAction(client.account.endSession.mutate, { done: "That device is signed out." });
	const endOthers = useAction(() => client.account.endOtherSessions.mutate(), {
		done: "Your other devices are signed out.",
	});

	return (
		<Section
			title="Where you are signed in"
			action={
				(sessions.data?.length ?? 0) > 1 && (
					<Button busy={endOthers.isPending} onClick={() => endOthers.mutate(undefined)}>
						Sign out everywhere else
					</Button>
				)
			}
		>
			<Problem error={end.error ?? endOthers.error} />
			<Loaded query={sessions} what="your sessions">
				{(rows) => (
					<Records label="Where you are signed in">
						{rows.map((row) => (
							<RecordRow
								key={row.id}
								title={deviceName(row.userAgent)}
								detail={
									row.current ? (
										"This device"
									) : (
										<>
											Last used <Time at={row.lastUsedAt} />
										</>
									)
								}
								facts={
									<span>
										Ends <Time at={row.expiresAt} />
									</span>
								}
								actions={
									!row.current && (
										<Button
											aria-label={`Sign out ${deviceName(row.userAgent)}`}
											busy={
												end.isPending && end.variables.sessionId === row.id
											}
											onClick={() => end.mutate({ sessionId: row.id })}
										>
											Sign out
										</Button>
									)
								}
							/>
						))}
					</Records>
				)}
			</Loaded>
		</Section>
	);
}

interface AccountProps {
	onSignOut: () => Promise<void>;
	/** Sections that only one of the two apps has. */
	children?: ReactNode;
}

export function Account({ onSignOut, children }: AccountProps) {
	const { signInChangesInPanel } = useMe();
	const signOut = useMutation({ mutationFn: onSignOut });

	return (
		<Page
			title="Account"
			action={
				<Button busy={signOut.isPending} onClick={() => signOut.mutate()}>
					Sign out
				</Button>
			}
		>
			<Problem error={signOut.error} />
			<div className="stack-wide measure">
				<div className="stack">
					<Name />
					<Email />
				</div>
				{signInChangesInPanel ? (
					<p>
						You have an administrator role, so change how you sign in under Account in
						the admin panel.
					</p>
				) : (
					<Section title="Authenticator app">
						<Authenticator />
					</Section>
				)}
				{children}
				<Sessions />
				<ThemeChoice />
			</div>
		</Page>
	);
}
