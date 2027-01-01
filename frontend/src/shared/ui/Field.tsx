import {
	type InputHTMLAttributes,
	type ReactNode,
	type SelectHTMLAttributes,
	type TextareaHTMLAttributes,
	useId,
} from "react";
import styles from "./Field.module.css";

interface Described {
	label: ReactNode;
	hint?: ReactNode;
	error?: string | undefined;
	/** The label is only read out, where the place on the page already says it. */
	labelHidden?: boolean;
}

function useField({ hint, error }: Pick<Described, "hint" | "error">) {
	const id = useId();
	const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ");

	return {
		id,
		control: {
			id,
			"aria-describedby": describedBy || undefined,
			"aria-invalid": error ? (true as const) : undefined,
		},
	};
}

function Frame({
	id,
	label,
	hint,
	error,
	labelHidden,
	children,
}: Described & { id: string; children: ReactNode }) {
	return (
		<div className={styles.field}>
			<label htmlFor={id} className={labelHidden ? "visually-hidden" : styles.label}>
				{label}
			</label>
			{hint && (
				<p id={`${id}-hint`} className={styles.hint}>
					{hint}
				</p>
			)}
			{children}
			{error && (
				<p id={`${id}-error`} className={styles.error}>
					{error}
				</p>
			)}
		</div>
	);
}

type TextProps = Described & InputHTMLAttributes<HTMLInputElement> & { unit?: string | undefined };

export function TextField({
	label,
	hint,
	error,
	labelHidden,
	unit,
	className,
	...rest
}: TextProps) {
	const { id, control } = useField({ hint, error });

	return (
		<Frame {...{ id, label, hint, error, labelHidden }}>
			<span className={styles.unit}>
				<input
					type="text"
					{...rest}
					{...control}
					className={`${styles.input} ${className ?? ""}`}
				/>
				{unit && <span className={styles.unitText}>{unit}</span>}
			</span>
		</Frame>
	);
}

type AreaProps = Described & TextareaHTMLAttributes<HTMLTextAreaElement>;

export function TextArea({ label, hint, error, labelHidden, ...rest }: AreaProps) {
	const { id, control } = useField({ hint, error });

	return (
		<Frame {...{ id, label, hint, error, labelHidden }}>
			<textarea rows={3} {...rest} {...control} className={styles.input} />
		</Frame>
	);
}

type SelectProps = Described & SelectHTMLAttributes<HTMLSelectElement>;

export function SelectField({ label, hint, error, labelHidden, children, ...rest }: SelectProps) {
	const { id, control } = useField({ hint, error });

	return (
		<Frame {...{ id, label, hint, error, labelHidden }}>
			<select {...rest} {...control} className={styles.input}>
				{children}
			</select>
		</Frame>
	);
}

type CheckProps = InputHTMLAttributes<HTMLInputElement> & { label: ReactNode; hint?: ReactNode };

/** A checkbox, or with type="radio" one choice of a group. */
export function Check({ label, hint, type = "checkbox", ...rest }: CheckProps) {
	const id = useId();

	return (
		<div className={styles.check}>
			<input
				{...rest}
				id={id}
				type={type}
				aria-describedby={hint ? `${id}-hint` : undefined}
			/>
			<label htmlFor={id}>{label}</label>
			{hint && (
				<p id={`${id}-hint`} className={styles.hint}>
					{hint}
				</p>
			)}
		</div>
	);
}

export function Group({ legend, children }: { legend: ReactNode; children: ReactNode }) {
	return (
		<fieldset>
			<legend className={styles.label}>{legend}</legend>
			<div className={styles.group}>{children}</div>
		</fieldset>
	);
}
