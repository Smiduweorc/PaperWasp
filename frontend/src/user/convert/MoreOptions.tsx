import { formatHours } from "../../shared/format";
import { useStore } from "../../shared/store";
import { Check, SelectField, TextField } from "../../shared/ui/Field";
import type { Limits } from "./Choices";
import { type Catalogue, type Choice, type OptionRule, offeredOptions } from "./catalogue";
import styles from "./MoreOptions.module.css";
import { change, draft } from "./store";

const OPTIONS: Record<string, { label: string; hint?: string; unit?: string }> = {
	quality: { label: "Quality", hint: "From 1 (smallest file) to 100 (best picture)." },
	maxWidth: { label: "Maximum width", unit: "pixels" },
	maxHeight: { label: "Maximum height", unit: "pixels" },
	stripMetadata: {
		label: "Remove metadata",
		hint: "Hidden details, such as where a photo was taken and with which camera.",
	},
	dpi: { label: "Page resolution", unit: "dots per inch" },
	videoQuality: { label: "Video quality" },
	audioBitrate: { label: "Audio quality", unit: "kbit/s" },
};
const CHOICES: Record<string, string> = {
	small: "Smaller file",
	balanced: "Balanced",
	high: "Best quality",
};

function Option({ name, rule }: { name: string; rule: OptionRule }) {
	const { options } = useStore(draft);
	const { label, hint, unit } = OPTIONS[name] ?? { label: name };
	const { [name]: value, ...others } = options;
	const set = (next: string | number | boolean | undefined) =>
		change({ options: next === undefined ? others : { ...others, [name]: next } });

	if (rule.type === "boolean") {
		return (
			<Check
				label={label}
				hint={hint}
				// The server removes them unless it is told otherwise.
				checked={value !== false}
				onChange={({ target }) => set(target.checked ? undefined : false)}
			/>
		);
	}
	if (rule.type === "choice") {
		return (
			<SelectField
				label={label}
				value={String(value ?? "balanced")}
				onChange={({ target }) => set(target.value)}
			>
				{rule.values.map((one) => (
					<option key={one} value={one}>
						{CHOICES[one] ?? one}
					</option>
				))}
			</SelectField>
		);
	}

	return (
		<TextField
			label={label}
			hint={hint}
			unit={unit}
			type="number"
			inputMode="numeric"
			min={rule.min}
			max={rule.max}
			step={1}
			placeholder="Default"
			value={value === undefined ? "" : String(value)}
			onChange={({ target }) => set(target.value === "" ? undefined : target.valueAsNumber)}
		/>
	);
}

const KEEP_HOURS = [1, 24, 3 * 24, 7 * 24, 14 * 24, 30 * 24, 90 * 24, 365 * 24];

function KeepTime({ limits }: { limits: Limits }) {
	const { keepHours } = useStore(draft);
	const { resultKeepHours, resultKeepHoursMin, resultKeepHoursMax } = limits;
	const offered = [...new Set([...KEEP_HOURS, resultKeepHoursMin, resultKeepHoursMax])]
		.filter((hours) => hours >= resultKeepHoursMin && hours <= resultKeepHoursMax)
		.filter((hours) => hours !== resultKeepHours)
		.sort((a, b) => a - b);

	return (
		<SelectField
			label="Keep the converted files for"
			value={keepHours ?? ""}
			onChange={({ target }) =>
				change({ keepHours: target.value === "" ? undefined : Number(target.value) })
			}
		>
			<option value="">{formatHours(resultKeepHours)} (default)</option>
			{offered.map((hours) => (
				<option key={hours} value={hours}>
					{formatHours(hours)}
				</option>
			))}
		</SelectField>
	);
}

interface Props {
	catalogue: Catalogue;
	choices: readonly Choice[];
	limits: Limits | undefined;
}

export function MoreOptions({ catalogue, choices, limits }: Props) {
	const { phase } = useStore(draft);

	return (
		<details>
			<summary>Options</summary>
			<fieldset disabled={phase === "starting"} className={styles.options}>
				{limits && <KeepTime limits={limits} />}
				{offeredOptions(catalogue, choices).map((name) => {
					const rule = catalogue.options[name];

					return rule && <Option key={name} name={name} rule={rule} />;
				})}
			</fieldset>
		</details>
	);
}
