import type { Permission } from "@paperwasp/backend/permissions";
import type { inferInput, inferOutput } from "@trpc/tanstack-react-query";
import type { trpc } from "../api/client";
import { formatBytes, formatHours, formatNumber } from "../format";
import { byName, formatName, INPUT_FORMATS, TARGET_FORMATS } from "../formats";

export type Settings = inferOutput<typeof trpc.settings.get>["effective"];
export type SettingKey = keyof Settings;
export type SettingValues = inferInput<typeof trpc.settings.preview>["set"];

/** What a person types to find a setting whose name has another word. */
const EVERYDAY_WORDS: Partial<Record<SettingKey, string>> = {
	maxFileBytes: "file size limit upload big",
	maxStoredBytes: "disk space quota full",
	maxWaitingTasks: "queue limit quota",
	maxRunningTasks: "parallel concurrent speed limit",
	allowedInputs: "formats file types accept block extensions",
	allowedTargets: "formats file types output",
	virusScan: "virus malware antivirus clamav security",
	scanPieceBytes: "virus malware clamav large",
	patternScan: "virus malware yara",
	acceptUnscannable: "virus malware large",
	inputKeepHours: "retention delete storage uploads expire",
	resultKeepHours: "retention delete storage converted expire",
	resultKeepHoursMin: "retention storage minimum",
	resultKeepHoursMax: "retention storage maximum",
	jobHistoryDays: "retention delete log",
	auditOnlineDays: "retention log archive",
	twoPersonApproval: "approval four eyes security",
};

export const settingAnchor = (key: SettingKey): string => `setting-${key}`;

/** Settings of the organisation by name, section or everyday word. */
export function findSettings(text: string): { key: SettingKey; name: string }[] {
	const wanted = text.toLowerCase();

	return SETTING_GROUPS.flatMap(({ name: group, keys }) =>
		keys
			.filter((key) =>
				[FIELDS[key].name, group, EVERYDAY_WORDS[key]]
					.join(" ")
					.toLowerCase()
					.includes(wanted),
			)
			.map((key) => ({ key, name: FIELDS[key].name })),
	);
}

const BYTES: Partial<Record<Field["kind"], number>> = {
	megabytes: 1024 ** 2,
	gigabytes: 1024 ** 3,
};
const DAY_HOURS = 24;

interface Field {
	name: string;
	about?: string;
	kind: "megabytes" | "gigabytes" | "count" | "hours" | "days" | "formats" | "switch" | "choice";
	/** For "choice", in the order shown. */
	choices?: Record<string, string>;
	/** For one department. For the organisation it is always "settings.manage". */
	needs?: Permission;
	min?: number;
	max?: number;
}

export const FIELDS: Record<SettingKey, Field> = {
	maxFileBytes: {
		name: "Largest file",
		kind: "megabytes",
		needs: "quotas.manage",
		min: 1,
		max: 640_000,
	},
	maxStoredBytes: {
		name: "Storage for each department",
		about: "Uploads and converted files together. New uploads are refused when it is full.",
		kind: "gigabytes",
		needs: "quotas.manage",
		min: 1,
		max: 8_000_000,
	},
	maxWaitingTasks: {
		name: "Most files that can wait",
		about: "New files are refused above this number until some are finished.",
		kind: "count",
		needs: "quotas.manage",
		min: 0,
		max: 10_000_000,
	},
	maxRunningTasks: {
		name: "Files converted at the same time",
		kind: "count",
		needs: "quotas.manage",
		min: 0,
		max: 10_000,
	},
	allowedTargets: {
		name: "Formats people may convert to",
		kind: "formats",
		needs: "quotas.manage",
	},
	allowedInputs: {
		name: "Types of files people may upload",
		kind: "formats",
		needs: "quotas.manage",
	},
	virusScan: {
		name: "Scan every file for viruses",
		about: "If this is off, files are converted and can be downloaded without a scan.",
		kind: "switch",
	},
	scanPieceBytes: {
		name: "Scan pictures, audio and video in pieces above",
		about: "A lower value needs less memory on the scanner. ClamAV can scan at most 2000 MB at once.",
		kind: "megabytes",
		min: 32,
		max: 2000,
	},
	patternScan: {
		name: "Search whole files for known patterns (YARA)",
		about: "Finds what a scan in pieces can miss. Checking every file makes each conversion slower.",
		kind: "choice",
		choices: { large: "Files scanned in pieces", all: "Every file", off: "Never" },
	},
	acceptUnscannable: {
		name: "Accept documents that are too large to scan",
		about: "Office files, PDFs and e-books over 2000 MB. They are converted without a virus scan.",
		kind: "switch",
	},
	inputKeepHours: {
		name: "Keep originals for",
		about: "Counted from the end of the conversion.",
		kind: "hours",
		needs: "department.retention",
		min: 1,
		max: 720,
	},
	resultKeepHours: {
		name: "Keep results for",
		about: "People can choose another time for each conversion.",
		kind: "hours",
		needs: "department.retention",
		min: 1,
		max: 8760,
	},
	resultKeepHoursMin: {
		name: "Shortest time a person can choose",
		kind: "hours",
		needs: "department.retention",
		min: 1,
		max: 8760,
	},
	resultKeepHoursMax: {
		name: "Longest time a person can choose",
		kind: "hours",
		needs: "department.retention",
		min: 1,
		max: 8760,
	},
	jobHistoryDays: {
		name: "Keep the history for",
		kind: "days",
		needs: "department.retention",
		min: 1,
		max: 3650,
	},
	auditOnlineDays: {
		name: "Keep the audit trail online for",
		about: "After that it is only in the sealed archive.",
		kind: "days",
		min: 30,
		max: 3650,
	},
	twoPersonApproval: {
		name: "Ask a second person for sensitive changes",
		about: "Applies once two people have permission to approve.",
		kind: "switch",
	},
};

export const SETTING_GROUPS: { name: string; keys: SettingKey[] }[] = [
	{
		name: "Conversions",
		keys: [
			"maxFileBytes",
			"maxStoredBytes",
			"maxWaitingTasks",
			"maxRunningTasks",
			"allowedInputs",
			"allowedTargets",
		],
	},
	{
		name: "File scanning",
		keys: ["virusScan", "scanPieceBytes", "patternScan", "acceptUnscannable"],
	},
	{
		name: "Storage times",
		keys: [
			"inputKeepHours",
			"resultKeepHours",
			"resultKeepHoursMin",
			"resultKeepHoursMax",
			"jobHistoryDays",
		],
	},
	{ name: "Security", keys: ["twoPersonApproval", "auditOnlineDays"] },
];

export const UNITS: Partial<Record<Field["kind"], string>> = {
	megabytes: "MB",
	gigabytes: "GB",
	hours: "hours",
	days: "days",
};

export const toField = (kind: Field["kind"], value: number): number => value / (BYTES[kind] ?? 1);
export const fromField = (kind: Field["kind"], typed: number): number =>
	Math.round(typed * (BYTES[kind] ?? 1));

export function describeSetting(key: SettingKey, value: Settings[SettingKey] | undefined): string {
	const { kind, choices } = FIELDS[key];

	if (value === undefined) return "inherited";
	if (value === null) return "all formats";
	if (Array.isArray(value)) return value.map(formatName).join(", ") || "none";
	if (typeof value === "boolean") return value ? "yes" : "no";
	if (choices) return choices[String(value)] ?? String(value);
	if (typeof value === "string") return value === "off" ? "no" : "yes";
	if (BYTES[kind]) return formatBytes(value);
	if (kind === "hours") return formatHours(value);
	if (kind === "days") return formatHours(value * DAY_HOURS);

	return formatNumber(value);
}

export const allFormats = (key: SettingKey): readonly string[] =>
	byName(key === "allowedInputs" ? INPUT_FORMATS : TARGET_FORMATS);

/** "10 GB to 500 MB", and for formats only those that come or go. */
export function describeChange(
	key: SettingKey,
	before: Settings[SettingKey],
	after: Settings[SettingKey] | undefined,
): string {
	if (after === undefined) return "the organisation's value again";
	if (FIELDS[key].kind !== "formats")
		return `${describeSetting(key, before)} to ${describeSetting(key, after)}`;
	if (after === null) return "all formats, also those added later";

	const [was, is] = [before ?? allFormats(key), after] as (readonly string[])[];
	const removed = was?.filter((format) => !is?.includes(format)) ?? [];
	const added = is?.filter((format) => !was?.includes(format)) ?? [];
	const verb = key === "allowedInputs" ? "accepted" : "offered";
	const parts = [
		removed.length > 0 && `no longer ${verb}: ${removed.map(formatName).join(", ")}`,
		added.length > 0 && `now ${verb}: ${added.map(formatName).join(", ")}`,
	].filter((part) => part !== false);

	return parts.join(". ") || "the same formats, but none that are added later";
}
