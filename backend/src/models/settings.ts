import { type } from "arktype";
import { INPUT_FORMATS, TARGET_FORMATS } from "../conversions/catalogue";
import { Reason } from "./people";

const Settings = type({
	// 10,000 parts of 64 MiB, the most one multipart upload can hold.
	maxFileBytes: "1 <= number.integer <= 671088640000",
	/** Of one department, uploads and results together. */
	maxStoredBytes: "1 <= number.integer <= 9007199254740991",
	maxWaitingTasks: "0 <= number.integer <= 10000000",
	maxRunningTasks: "0 <= number.integer <= 10000",
	inputKeepHours: "1 <= number.integer <= 720",
	resultKeepHours: "1 <= number.integer <= 8760",
	resultKeepHoursMin: "1 <= number.integer <= 8760",
	resultKeepHoursMax: "1 <= number.integer <= 8760",
	jobHistoryDays: "1 <= number.integer <= 3650",
	/** Null allows every format on offer. */
	allowedTargets: type
		.enumerated(...TARGET_FORMATS)
		.array()
		.atMostLength(100)
		.or("null"),
	/** What people may upload. Null allows every format on offer. */
	allowedInputs: type
		.enumerated(...INPUT_FORMATS)
		.array()
		.atMostLength(100)
		.or("null"),
	/** Off: files are converted and handed out although no scanner has seen them. */
	virusScan: "boolean",
	/** Larger pictures, sound and films go to ClamAV in pieces. It takes 2 GiB at most. */
	scanPieceBytes: "33554432 <= number.integer <= 2097152000",
	/** YARA-X, which reads a file of any size as a whole: `large` means those in pieces. */
	patternScan: "'large' | 'all' | 'off'",
	/** Documents over 2000 MiB, which ClamAV cannot unpack. */
	acceptUnscannable: "boolean",
	auditOnlineDays: "30 <= number.integer <= 3650",
	/** `auto` asks for a second person as soon as two people can approve. */
	twoPersonApproval: "'auto' | 'off'",
});
export type Settings = typeof Settings.infer;
export type SettingKey = keyof Settings;

/** What one organisation or department sets itself. Anything left out is inherited. */
export const SettingValues = Settings.partial().onUndeclaredKey("delete");
export type SettingValues = typeof SettingValues.infer;

const SETTING_KEYS = Settings.props.map((prop) => prop.key as SettingKey);

/** A change to the organisation, or to one department when `departmentId` is given. */
export const SettingsPatch = type({
	"departmentId?": "string.uuid",
	set: Settings.partial().onUndeclaredKey("reject"),
	/** Goes back to the inherited value. */
	"reset?": type
		.enumerated(...SETTING_KEYS)
		.array()
		.atMostLength(20),
});
export type SettingsPatch = typeof SettingsPatch.infer;

export const ChangeSettingsInput = SettingsPatch.and({ reason: Reason });
export const SettingsScopeInput = type({ "departmentId?": "string.uuid" });
export const ListSettingVersionsInput = type({
	"departmentId?": "string.uuid",
	"limit?": "1 <= number.integer <= 100",
	/** The id of the last version you have. */
	"cursor?": "string.uuid",
});
export const RestoreSettingsInput = type({ versionId: "string.uuid", reason: Reason });
