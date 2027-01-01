import { useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { requestConfirmation } from "../api/confirmation";
import { describeError, needsConfirmation } from "../api/errors";
import { Button } from "./Button";
import { CombLoading } from "./CombProgress";
import styles from "./States.module.css";
import { Wasp } from "./Wasp";

interface LoadingProps {
	what: string;
	/** The page has nothing else to show, so the wasp comes after a second. */
	isPage?: boolean;
}

/** Appears after a moment, so that a quick answer does not flash. */
export function Loading({ what, isPage = false }: LoadingProps) {
	return (
		<div role="status" className={styles.loading}>
			<p className="row">
				<CombLoading />
				Loading {what}...
			</p>
			{isPage && (
				<div className={styles.late}>
					<Wasp />
				</div>
			)}
		</div>
	);
}

interface EmptyProps {
	title: string;
	/** What the wasp says. */
	line?: string;
	/** Without the wasp: for approvals, roles, keys and the audit trail. */
	isPlain?: boolean;
	children?: ReactNode;
}

export function Empty({ title, line, isPlain = false, children }: EmptyProps) {
	return (
		<div className={styles.empty}>
			{!isPlain && <Wasp line={line} />}
			<p className="strong">{title}</p>
			{children}
		</div>
	);
}

interface FailedProps {
	error: unknown;
	/** What could not be shown, as in "the audit trail". */
	what: string;
	onRetry: () => unknown;
	isPage?: boolean;
}

export function Failed({ error, what, onRetry, isPage = false }: FailedProps) {
	const queryClient = useQueryClient();

	if (needsConfirmation(error)) {
		const confirm = async () => {
			// The codes open everything on the page, not only this part of it.
			if (await requestConfirmation()) await queryClient.invalidateQueries();
		};

		return (
			<div className={styles.empty}>
				<p className="strong">Enter your codes to open {what}</p>
				<Button kind="primary" onClick={confirm}>
					Enter codes
				</Button>
			</div>
		);
	}

	const box = (
		<div role="alert" className={styles.failed}>
			<p className="strong">
				{what[0]?.toUpperCase()}
				{what.slice(1)} could not be loaded
			</p>
			<p>{describeError(error)}</p>
			<Button onClick={() => onRetry()}>Try again</Button>
		</div>
	);

	return isPage ? (
		<div className="stack">
			<Wasp />
			{box}
		</div>
	) : (
		box
	);
}

/** An action that did not work, beside the action. */
export function Problem({ error }: { error: unknown }) {
	if (!error) return null;

	return (
		<p role="alert" className={styles.problem}>
			{describeError(error)}
		</p>
	);
}

export function Notice({ tone, children }: { tone: "care" | "good" | "bad"; children: ReactNode }) {
	return <div className={`${styles.notice} ${styles[tone]}`}>{children}</div>;
}

export interface Answer<T> {
	data: T | undefined;
	error: unknown;
	refetch: () => unknown;
}

/** The states every request has. Old data stays visible while a newer answer fails. */
export function Loaded<T>({
	query,
	what,
	isPage = false,
	children,
}: {
	query: Answer<T>;
	what: string;
	/** What is loaded fills the page. Then the wasp may appear, see Loading. */
	isPage?: boolean;
	children: (data: T) => ReactNode;
}) {
	if (query.data !== undefined) return children(query.data);
	if (query.error) {
		return <Failed error={query.error} what={what} onRetry={query.refetch} isPage={isPage} />;
	}

	return <Loading what={what} isPage={isPage} />;
}
