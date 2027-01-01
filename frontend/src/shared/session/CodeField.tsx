import { TextField } from "../ui/Field";

export type CodeKind = "email" | "authenticator" | "recovery";

export const CODE_LENGTHS: Record<CodeKind, number> = { email: 8, authenticator: 6, recovery: 23 };
const LABELS: Record<CodeKind, string> = {
	email: "Code from the email",
	authenticator: "Code from your authenticator app",
	recovery: "Recovery code",
};

interface Props {
	kind: CodeKind;
	value: string;
	onChange: (code: string) => void;
	hint?: string;
	error?: string | undefined;
	autoFocus?: boolean;
}

/** People type and paste codes with spaces in them. */
export const isComplete = (kind: CodeKind, code: string): boolean =>
	code.replace(/\s/g, "").length === CODE_LENGTHS[kind];

export function CodeField({ kind, value, onChange, autoFocus, ...rest }: Props) {
	return (
		<TextField
			{...rest}
			label={LABELS[kind]}
			className="mono"
			inputMode={kind === "recovery" ? "text" : "numeric"}
			autoComplete="one-time-code"
			spellCheck={false}
			maxLength={40}
			required
			autoFocus={autoFocus}
			value={value}
			onChange={(event) => onChange(event.target.value)}
		/>
	);
}
