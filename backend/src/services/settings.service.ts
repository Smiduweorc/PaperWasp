import { isDeepStrictEqual } from "node:util";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { type Need, registerAction, requestOrRun } from "../approvals/engine";
import { refuse, requireActor } from "../auth/authorize";
import { can } from "../auth/permissions";
import type { Transaction } from "../auth/revocation";
import { departments, settingVersions } from "../db/schema";
import { AppError, parseInput } from "../lib/errors";
import {
	ChangeSettingsInput,
	ListSettingVersionsInput,
	RestoreSettingsInput,
	type SettingKey,
	type Settings,
	SettingsPatch,
	SettingsScopeInput,
	SettingValues,
} from "../models/settings";
import { countOutlived } from "../settings/retention";
import { effectiveSettings, forDepartment, forOrganisation, ownValues } from "../settings/settings";
import { writeAudit } from "./audit.service";
import type { ServiceCtx } from "./context";

/** Who may change what in a department. The other settings exist only once. */
const DEPARTMENT_KEYS: Partial<Record<SettingKey, "quotas.manage" | "department.retention">> = {
	maxFileBytes: "quotas.manage",
	maxWaitingTasks: "quotas.manage",
	maxRunningTasks: "quotas.manage",
	allowedTargets: "quotas.manage",
	allowedInputs: "quotas.manage",
	inputKeepHours: "department.retention",
	resultKeepHours: "department.retention",
	resultKeepHoursMin: "department.retention",
	resultKeepHoursMax: "department.retention",
	jobHistoryDays: "department.retention",
};
/** Lower means that something is deleted sooner. */
const RETENTION_KEYS = [
	"inputKeepHours",
	"resultKeepHours",
	"resultKeepHoursMax",
	"jobHistoryDays",
	"auditOnlineDays",
] as const satisfies SettingKey[];
/** Less than before is looked at, or files are let through that nobody can look at. */
const weakensScan = (before: Settings, after: Settings): boolean =>
	(before.virusScan && !after.virusScan) ||
	PATTERN_SCANS.indexOf(after.patternScan) < PATTERN_SCANS.indexOf(before.patternScan) ||
	(!before.acceptUnscannable && after.acceptUnscannable);
const PATTERN_SCANS: Settings["patternScan"][] = ["off", "large", "all"];
const MAX_DEPARTMENTS = 10_000;

const patchedKeys = ({ set, reset = [] }: SettingsPatch) =>
	[...new Set([...Object.keys(set), ...reset])] as SettingKey[];

function needsFor(patch: SettingsPatch): [Need, ...Need[]] {
	const { departmentId } = patch;

	if (!departmentId) return [{ permission: "settings.manage" }];

	const permissions = patchedKeys(patch).map((key) => {
		const permission = DEPARTMENT_KEYS[key];

		if (!permission) {
			throw new AppError("BAD_REQUEST", `${key} is set for the whole organisation only.`);
		}

		return permission;
	});
	const [first, ...others] = new Set(permissions);

	if (!first) throw new AppError("BAD_REQUEST", "Name at least one setting to change.");

	return [
		{ permission: first, departmentId },
		...others.map((permission) => ({ permission, departmentId })),
	];
}

interface Plan {
	own: SettingValues;
	before: Settings;
	after: Settings;
}

/** Works out the result, and refuses one that contradicts itself or the organisation. */
async function plan(tx: Transaction, patch: SettingsPatch): Promise<Plan> {
	const { departmentId, set, reset = [] } = patch;
	const organisation = forOrganisation(await ownValues(tx, null));
	const current = departmentId ? await ownValues(tx, departmentId) : await ownValues(tx, null);
	const own: SettingValues = { ...current, ...set };

	for (const key of reset) {
		if (key in set) throw new AppError("BAD_REQUEST", `${key} is both set and reset.`);
		delete own[key];
	}

	const resolve = (values: SettingValues) =>
		departmentId ? forDepartment(organisation, values) : forOrganisation(values);
	const after = resolve(own);

	for (const key of Object.keys(set) as SettingKey[]) {
		if (!isDeepStrictEqual(after[key], set[key])) {
			throw new AppError("BAD_REQUEST", `${key} is outside the organisation's limits.`);
		}
	}

	if (
		after.resultKeepHours < after.resultKeepHoursMin ||
		after.resultKeepHours > after.resultKeepHoursMax
	) {
		throw new AppError(
			"BAD_REQUEST",
			"The usual time must be between the shortest and longest.",
		);
	}

	return { own, before: resolve(current), after };
}

async function requireScope(tx: Transaction, departmentId: string | undefined): Promise<void> {
	if (!departmentId) return;

	const [found] = await tx
		.select({ id: departments.id })
		.from(departments)
		.where(eq(departments.id, departmentId));

	if (!found) throw new AppError("NOT_FOUND", "There is no such department.");
}

const changeSettingsAction = registerAction({
	name: "settings.change",
	schema: SettingsPatch,
	needs: needsFor,
	async needsSecondPerson(tx, patch) {
		const { before, after } = await plan(tx, patch);

		return (
			RETENTION_KEYS.some((key) => after[key] < before[key]) ||
			weakensScan(before, after) ||
			(before.twoPersonApproval !== "off" && after.twoPersonApproval === "off")
		);
	},
	async execute(ctx, tx, patch) {
		const { departmentId } = patch;

		await requireScope(tx, departmentId);

		const { own, before, after } = await plan(tx, patch);
		const changed = patchedKeys(patch).filter(
			(key) => !isDeepStrictEqual(before[key], after[key]),
		);

		if (changed.length === 0) throw new AppError("BAD_REQUEST", "This changes nothing.");
		if (!ctx.reason) throw new AppError("BAD_REQUEST", "Give a reason.");

		const [version] = await tx
			.insert(settingVersions)
			.values({
				departmentId,
				values: own,
				reason: ctx.reason,
				changedById: ctx.actor?.id,
				// now() is when the transaction began, before it waited for the lock.
				createdAt: sql`clock_timestamp()`,
			})
			.returning();

		if (!version) throw new AppError("INTERNAL", "Insert returned no row");

		const only = (settings: Settings) =>
			Object.fromEntries(changed.map((key) => [key, settings[key]]));

		await writeAudit(tx, ctx, {
			action: "settings.changed",
			...(departmentId && { departmentId }),
			target: { type: "setting_version", id: version.id },
			detail: { from: only(before), to: only(after), reason: ctx.reason },
		});

		return version;
	},
});

/** Members see their department's limits, because they work within them. */
async function requireReader(ctx: ServiceCtx, departmentId: string | undefined): Promise<void> {
	const { access } = requireActor(ctx.actor);

	if (can(access, "settings.manage") || can(access, "quotas.manage")) return;
	if (departmentId && access.departmentIds.includes(departmentId)) return;

	await refuse(ctx, "settings.view", "You cannot see these settings.");
}

/** What applies now, and which of it was set here rather than inherited. */
export async function getSettings(ctx: ServiceCtx, input: unknown) {
	const { departmentId } = parseInput(SettingsScopeInput, input);

	await requireReader(ctx, departmentId);
	await requireScope(ctx.db, departmentId);

	return {
		own: await ownValues(ctx.db, departmentId ?? null),
		effective: await effectiveSettings(ctx.db, departmentId ?? null),
	};
}

/** Deleting data sooner, scanning less, or no longer asking for a second person, may first need one. */
export async function changeSettings(ctx: ServiceCtx, input: unknown) {
	const { reason, ...patch } = parseInput(ChangeSettingsInput, input);

	return requestOrRun(ctx, changeSettingsAction, patch, reason);
}

/** How many files the next sweep would delete because of this change. */
export async function previewSettings(
	ctx: ServiceCtx,
	input: unknown,
): Promise<{ filesDeleted: number }> {
	const patch = parseInput(SettingsPatch, input);
	const { access } = requireActor(ctx.actor);

	for (const { permission, departmentId } of needsFor(patch)) {
		if (!can(access, permission, departmentId)) {
			return refuse(ctx, permission, `You need the permission "${permission}".`);
		}
	}

	await requireScope(ctx.db, patch.departmentId);

	const { before, after } = await plan(ctx.db, patch);

	if (patch.departmentId) {
		return { filesDeleted: await countOutlived(ctx.db, patch.departmentId, { before, after }) };
	}

	const all = await ctx.db
		.select({ id: departments.id })
		.from(departments)
		.orderBy(asc(departments.id))
		.limit(MAX_DEPARTMENTS);
	let filesDeleted = 0;

	for (const { id } of all) {
		const own = await ownValues(ctx.db, id);
		filesDeleted += await countOutlived(ctx.db, id, {
			before: forDepartment(before, own),
			after: forDepartment(after, own),
		});
	}

	return { filesDeleted };
}

/** Newest first. The first one is in force. */
export async function listSettingVersions(ctx: ServiceCtx, input: unknown) {
	const { departmentId, limit = 50, cursor } = parseInput(ListSettingVersionsInput, input);

	await requireReader(ctx, departmentId);

	return ctx.db
		.select()
		.from(settingVersions)
		.where(
			and(
				departmentId
					? eq(settingVersions.departmentId, departmentId)
					: isNull(settingVersions.departmentId),
				// In SQL, because a JavaScript Date drops the microseconds.
				cursor
					? sql`(${settingVersions.createdAt}, ${settingVersions.id}) < (select c.created_at, c.id from setting_versions c where c.id = ${cursor})`
					: undefined,
			),
		)
		.orderBy(desc(settingVersions.createdAt), desc(settingVersions.id))
		.limit(limit);
}

/** Makes a new version with the old values, by the same rules as any other change. */
export async function restoreSettings(ctx: ServiceCtx, input: unknown) {
	const { versionId, reason } = parseInput(RestoreSettingsInput, input);
	const { access } = requireActor(ctx.actor);
	const [version] = await ctx.db
		.select()
		.from(settingVersions)
		.where(eq(settingVersions.id, versionId));

	// The same answer to everybody who may not see it, so ids cannot be tried out.
	if (
		!version ||
		!(
			can(access, "settings.manage") ||
			can(access, "quotas.manage") ||
			(version.departmentId && access.departmentIds.includes(version.departmentId))
		)
	) {
		throw new AppError("NOT_FOUND", "There is no such version.");
	}

	const wanted = SettingValues.assert(version.values);
	const current = await ownValues(ctx.db, version.departmentId);
	const set = Object.fromEntries(
		Object.entries(wanted).filter(
			([key, value]) => !isDeepStrictEqual(value, current[key as SettingKey]),
		),
	);
	const reset = (Object.keys(current) as SettingKey[]).filter((key) => !(key in wanted));

	return requestOrRun(
		ctx,
		changeSettingsAction,
		{ ...(version.departmentId && { departmentId: version.departmentId }), set, reset },
		reason,
	);
}
