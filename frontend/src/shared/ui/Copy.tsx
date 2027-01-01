import { useState } from "react";
import { Button } from "./Button";
import styles from "./Copy.module.css";
import { Notice } from "./States";

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
	const [result, setResult] = useState<"copied" | "blocked" | null>(null);

	const copy = async () => {
		try {
			await navigator.clipboard.writeText(text);
			setResult("copied");
		} catch {
			setResult("blocked");
		}
	};

	return (
		<>
			<Button onClick={copy}>{result === "copied" ? "Copied" : label}</Button>
			<span role="status" className={result === "blocked" ? "small" : "visually-hidden"}>
				{result === "copied" && "Copied"}
				{result === "blocked" && "Copying is blocked. Select the text instead."}
			</span>
		</>
	);
}

/** For what the server gives out once: keys, signing secrets, recovery codes. */
export function ShownOnce({
	what,
	text,
	isMany,
}: {
	what: string;
	text: string;
	isMany?: boolean;
}) {
	return (
		<Notice tone="care">
			<p className="strong">
				Copy {what} now. {isMany ? "They are" : "It is"} not shown again.
			</p>
			<pre className={styles.secret}>{text}</pre>
			<CopyButton text={text} />
		</Notice>
	);
}

/** Programs have to name the department in every upload and conversion. */
export function DepartmentId({ id, name }: { id: string; name?: string | undefined }) {
	return (
		<div className="row">
			<span>Department ID{name && ` of ${name}`}</span>
			<code className="break">{id}</code>
			<CopyButton text={id} label="Copy ID" />
		</div>
	);
}
