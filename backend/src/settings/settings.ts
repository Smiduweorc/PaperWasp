import { desc, eq, isNull } from "drizzle-orm";
import type { Transaction } from "../auth/revocation";
import { settingVersions } from "../db/schema";
import { type Settings, SettingValues } from "../models/settings";

export type { Settings };

export const BUILT_IN_SETTINGS: Settings = {
	maxFileBytes: 10 * 1024 ** 3,
	maxStoredBytes: 1024 ** 4,
	maxWaitingTasks: 100_000,
	maxRunningTasks: 50,
	inputKeepHours: 24,
	resultKeepHours: 168,
	resultKeepHoursMin: 1,
	resultKeepHoursMax: 720,
	jobHistoryDays: 90,
	allowedTargets: null,
	allowedInputs: null,
	virusScan: true,
	scanPieceBytes: 256 * 1024 ** 2,
	patternScan: "large",
	acceptUnscannable: false,
	auditOnlineDays: 400,
	twoPersonApproval: "auto",
};

const between = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

function narrowed<Format extends string>(outer: Format[] | null, own: Format[] | null) {
	if (outer === null) return own;
	if (own === null) return outer;

	return own.filter((format) => outer.includes(format));
}

export const forOrganisation = (own: SettingValues): Settings => ({ ...BUILT_IN_SETTINGS, ...own });

/**
 * Cut to the organisation's limits on every read as well as on every change, because the
 * organisation can lower a limit after the department has set its own.
 */
export function forDepartment(organisation: Settings, own: SettingValues): Settings {
	const wanted = { ...organisation, ...own };
	const hours = (value: number) =>
		between(value, organisation.resultKeepHoursMin, organisation.resultKeepHoursMax);

	return {
		maxFileBytes: Math.min(wanted.maxFileBytes, organisation.maxFileBytes),
		maxStoredBytes: Math.min(wanted.maxStoredBytes, organisation.maxStoredBytes),
		maxWaitingTasks: Math.min(wanted.maxWaitingTasks, organisation.maxWaitingTasks),
		maxRunningTasks: Math.min(wanted.maxRunningTasks, organisation.maxRunningTasks),
		inputKeepHours: Math.min(wanted.inputKeepHours, organisation.inputKeepHours),
		resultKeepHours: hours(
			between(wanted.resultKeepHours, wanted.resultKeepHoursMin, wanted.resultKeepHoursMax),
		),
		resultKeepHoursMin: hours(wanted.resultKeepHoursMin),
		resultKeepHoursMax: hours(wanted.resultKeepHoursMax),
		jobHistoryDays: Math.min(wanted.jobHistoryDays, organisation.jobHistoryDays),
		allowedTargets: narrowed(organisation.allowedTargets, wanted.allowedTargets),
		allowedInputs: narrowed(organisation.allowedInputs, wanted.allowedInputs),
		virusScan: organisation.virusScan,
		scanPieceBytes: organisation.scanPieceBytes,
		patternScan: organisation.patternScan,
		acceptUnscannable: organisation.acceptUnscannable,
		auditOnlineDays: organisation.auditOnlineDays,
		twoPersonApproval: organisation.twoPersonApproval,
	};
}

/** What the organisation (null) or a department sets itself. Empty when it never did. */
export async function ownValues(
	tx: Pick<Transaction, "select">,
	departmentId: string | null,
): Promise<SettingValues> {
	const [newest] = await tx
		.select({ values: settingVersions.values })
		.from(settingVersions)
		.where(
			departmentId === null
				? isNull(settingVersions.departmentId)
				: eq(settingVersions.departmentId, departmentId),
		)
		.orderBy(desc(settingVersions.createdAt), desc(settingVersions.id))
		.limit(1);

	return newest ? SettingValues.assert(newest.values) : {};
}

/** The limits in force now: for one department, or for the organisation when null. */
export async function effectiveSettings(
	tx: Pick<Transaction, "select">,
	departmentId: string | null,
): Promise<Settings> {
	const organisation = forOrganisation(await ownValues(tx, null));

	return departmentId === null
		? organisation
		: forDepartment(organisation, await ownValues(tx, departmentId));
}
