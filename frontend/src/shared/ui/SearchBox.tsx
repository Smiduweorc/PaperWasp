import { useEffect, useState } from "react";
import { TextField } from "./Field";

const TYPING_PAUSE_MS = 250;

interface Props {
	label: string;
	value: string | undefined;
	onSearch: (text: string | undefined) => void;
}

/** Follows the address when Back changes it, and writes to it after a pause in typing. */
export function SearchBox({ label, value = "", onSearch }: Props) {
	const [typed, setTyped] = useState(value);
	const [shown, setShown] = useState(value);

	if (value !== shown) {
		setShown(value);
		// What comes back from the address after typing has no spaces at its ends.
		if (value !== typed.trim()) setTyped(value);
	}

	useEffect(() => {
		const text = typed.trim();
		if (text === value) return;

		const timer = setTimeout(() => onSearch(text || undefined), TYPING_PAUSE_MS);

		return () => clearTimeout(timer);
	}, [typed, value, onSearch]);

	return (
		<TextField
			label={label}
			type="search"
			autoComplete="off"
			spellCheck={false}
			maxLength={100}
			value={typed}
			onChange={(event) => setTyped(event.target.value)}
			// It searches by itself; Enter must not send the form around it.
			onKeyDown={(event) => {
				if (event.key === "Enter") event.preventDefault();
			}}
		/>
	);
}
