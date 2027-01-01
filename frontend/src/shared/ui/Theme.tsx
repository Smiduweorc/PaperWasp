import { useState } from "react";
import { Check, Group } from "./Field";

type Theme = "system" | "light" | "dark";
const THEME_KEY = "paperwasp.theme";
const NAMES: Record<Theme, string> = { system: "Same as device", light: "Light", dark: "Dark" };

const currentTheme = (): Theme =>
	(document.documentElement.dataset.theme as "light" | "dark" | undefined) ?? "system";

function apply(theme: Theme): void {
	if (theme === "system") {
		localStorage.removeItem(THEME_KEY);
		delete document.documentElement.dataset.theme;
	} else {
		localStorage.setItem(THEME_KEY, theme);
		document.documentElement.dataset.theme = theme;
	}
}

/** public/theme.js applies the saved choice before the first paint. */
export function ThemeChoice() {
	const [theme, setTheme] = useState(currentTheme);

	return (
		<Group legend="Theme">
			<div className="row">
				{(Object.keys(NAMES) as Theme[]).map((name) => (
					<Check
						key={name}
						type="radio"
						name="theme"
						label={NAMES[name]}
						checked={theme === name}
						onChange={() => {
							apply(name);
							setTheme(name);
						}}
					/>
				))}
			</div>
		</Group>
	);
}
