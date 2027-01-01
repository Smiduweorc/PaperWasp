import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, ilike, isNull, ne, or, sql } from "drizzle-orm";
import {
	authorize,
	authorizeCaller,
	callerCan,
	callerOwner,
	owns,
	refuse,
} from "../auth/authorize";
import type { Transaction } from "../auth/revocation";
import { scansInPieces, WHOLE_SCAN_BYTES } from "../conversions/catalogue";
import {
	CHECKED_BYTES,
	contentMatches,
	formatFromName,
	mismatchMessage,
} from "../conversions/formats";
import { files, tasks, users } from "../db/schema";
import { AppError, parseInput } from "../lib/errors";
import { DOWNLOAD_SECONDS, PART_BYTES, partSizes } from "../lib/storage";
import {
	CompleteUploadCall,
	CreateUploadInput,
	ListFilesInput,
	OpenOthersInput,
	UploadParams,
} from "../models/files";
import { effectiveSettings } from "../settings/settings";
import { writeAudit } from "./audit.service";
import { type ServiceCtx, sendMail, storageOf } from "./context";
import { requireFileApproval } from "./fileApproval";

export type FileRow = typeof files.$inferSelect;

/** Unfinished uploads are deleted after this long. */
const UPLOAD_HOURS = 24;
/** The Dispatcher measures the storage every 10 minutes. */
const MEASURED_WITHIN_MINUTES = 12;
const HOUR_MS = 60 * 60_000;

/** Past its time counts as gone at once, although the bytes go a few seconds later. */
const present = () =>
	and(ne(files.status, "deleted"), or(isNull(files.expiresAt), gt(files.expiresAt, new Date())));

const notFound = () => new AppError("NOT_FOUND", "There is no such file.");

/** What a caller may know about a file. The storage key stays inside. */
export function fileView(file: FileRow) {
	const { id, departmentId, ownerId, kind, status, name, format, size, createdAt, expiresAt } =
		file;

	return { id, departmentId, ownerId, kind, status, name, format, size, createdAt, expiresAt };
}

/** The caller's own file, in a department they still belong to. */
async function ownFile(tx: Transaction, ctx: ServiceCtx, id: string): Promise<FileRow> {
	const [file] = await tx
		.select()
		.from(files)
		.where(and(eq(files.id, id), present()));

	// The same answer for "not yours", so that ids cannot be tried out.
	if (!file || !owns(ctx, file) || !callerCan(ctx, "files.convert", file.departmentId)) {
		throw notFound();
	}

	return file;
}

/**
 * What was measured last plus everything newer, because adding up all files for each upload
 * would be slow. It counts the newest files twice for a few minutes, never too few.
 */
async function requireSpace(
	tx: Transaction,
	departmentId: string,
	size: number,
	maxStoredBytes: number,
): Promise<void> {
	const { rows } = await tx.execute<{ stored: string }>(sql`
		select (coalesce((select bytes from storage_days
				where department_id = ${departmentId}
					and day >= (now() at time zone 'UTC')::date - 1
				order by day desc limit 1), 0)
			+ coalesce((select sum(size) from files
				where department_id = ${departmentId} and deleted_at is null
					and created_at > now() - make_interval(mins => ${MEASURED_WITHIN_MINUTES})), 0)
		)::text as stored`);

	if (Number(rows[0]?.stored ?? 0) + size > maxStoredBytes) {
		throw new AppError(
			"CONFLICT",
			"Your department has no storage space left for this file. Delete files, or wait until older ones expire.",
		);
	}
}

/** Hands out one signed URL per part. The bytes never pass through this server. */
export async function createUpload(ctx: ServiceCtx, input: unknown) {
	const { departmentId, name, size } = parseInput(CreateUploadInput, input);
	const owner = await authorizeCaller(ctx, "files.convert", departmentId);
	const format = formatFromName(name);

	if (!format) throw new AppError("BAD_REQUEST", "Files of this type cannot be converted.");

	const { maxFileBytes, maxStoredBytes, allowedInputs, virusScan, acceptUnscannable } =
		await effectiveSettings(ctx.db, departmentId);

	if (allowedInputs && !allowedInputs.includes(format)) {
		throw new AppError("BAD_REQUEST", `Your department does not accept ${format} files.`);
	}

	if (size > maxFileBytes) {
		throw new AppError("BAD_REQUEST", `Files can have at most ${maxFileBytes} bytes.`);
	}

	// Said now, because the worker would only find out after the whole upload.
	if (size > WHOLE_SCAN_BYTES && !scansInPieces(format) && virusScan && !acceptUnscannable) {
		throw new AppError(
			"BAD_REQUEST",
			`A ${format} file can have at most 2000 MiB, because the virus scan has to unpack it as a whole.`,
		);
	}

	await requireSpace(ctx.db, departmentId, size, maxStoredBytes);

	const storage = storageOf(ctx);
	const id = randomUUID();
	const storageKey = `input/${departmentId}/${id}`;
	const uploadId = await storage.startUpload(storageKey);

	await ctx.db.transaction(async (tx) => {
		await tx.insert(files).values({
			id,
			departmentId,
			...owner,
			kind: "input",
			status: "uploading",
			name,
			format,
			size,
			storageKey,
			uploadId,
			expiresAt: new Date(Date.now() + UPLOAD_HOURS * HOUR_MS),
		});
		await writeAudit(tx, ctx, {
			action: "file.upload_started",
			departmentId,
			target: { type: "file", id },
			detail: { format, size },
		});
	});

	return {
		id,
		partBytes: PART_BYTES,
		parts: await storage.partUrls("public", storageKey, uploadId, size),
	};
}

/** New URLs for an upload that was interrupted, for the parts that are still missing. */
export async function resumeUpload(ctx: ServiceCtx, input: unknown) {
	const { id } = parseInput(UploadParams, input);
	const file = await ownFile(ctx.db, ctx, id);

	if (file.status !== "uploading" || !file.uploadId) {
		throw new AppError("CONFLICT", "This upload is already complete.");
	}

	const storage = storageOf(ctx);
	const done = await storage.uploadedParts(file.storageKey, file.uploadId);
	const parts = await storage.partUrls("public", file.storageKey, file.uploadId, file.size);
	const missing = parts.filter(({ number }) => !done.some((part) => part.number === number));

	return { id, partBytes: PART_BYTES, parts: missing, done };
}

async function discard(ctx: ServiceCtx, file: FileRow, message: string): Promise<never> {
	await storageOf(ctx).remove(file.storageKey);
	await ctx.db
		.update(files)
		.set({ status: "deleted", deletedAt: new Date(), uploadId: null })
		.where(eq(files.id, file.id));

	throw new AppError("BAD_REQUEST", message);
}

/** Joins the parts, then checks size and type. Calling it again gives the same answer. */
export async function completeUpload(ctx: ServiceCtx, input: unknown) {
	const { id, parts } = parseInput(CompleteUploadCall, input);
	const file = await ownFile(ctx.db, ctx, id);

	if (file.status !== "uploading" || !file.uploadId) return fileView(file);

	if (parts.length !== partSizes(file.size).length) {
		throw new AppError("BAD_REQUEST", "Some parts are missing.");
	}

	const storage = storageOf(ctx);
	await storage.finishUpload(file.storageKey, file.uploadId, parts);

	if ((await storage.size(file.storageKey)) !== file.size) {
		return discard(ctx, file, "The size does not match. Upload the file again.");
	}

	const start = await storage.firstBytes(file.storageKey, CHECKED_BYTES);

	if (!(await contentMatches(file.format, start))) {
		return discard(ctx, file, await mismatchMessage(file.format, start));
	}

	const { inputKeepHours } = await effectiveSettings(ctx.db, file.departmentId);
	const [ready] = await ctx.db
		.update(files)
		.set({
			status: "ready",
			uploadId: null,
			expiresAt: new Date(Date.now() + inputKeepHours * HOUR_MS),
		})
		.where(and(eq(files.id, id), eq(files.status, "uploading")))
		.returning();

	return fileView(ready ?? (await ownFile(ctx.db, ctx, id)));
}

export async function getFile(ctx: ServiceCtx, input: unknown) {
	const { id } = parseInput(UploadParams, input);

	return fileView(await ownFile(ctx.db, ctx, id));
}

/** Results come from a scanned input. An upload is checked when it is first converted. */
async function requireScanned(
	tx: Transaction,
	{ kind, scannedAt, departmentId }: FileRow,
): Promise<void> {
	if (kind !== "input" || scannedAt) return;

	const { virusScan } = await effectiveSettings(tx, departmentId);

	if (virusScan) {
		throw new AppError(
			"CONFLICT",
			"This file has not been scanned for viruses yet. That happens when it is converted.",
		);
	}
}

async function issueLink(
	tx: Transaction,
	ctx: ServiceCtx,
	file: FileRow,
	detail: Record<string, unknown> = {},
) {
	if (file.status !== "ready") throw notFound();

	await requireScanned(tx, file);
	await writeAudit(tx, ctx, {
		action: "file.download_link_issued",
		departmentId: file.departmentId,
		target: { type: "file", id: file.id },
		detail: { kind: file.kind, format: file.format, ...detail },
	});

	return {
		url: await storageOf(ctx).downloadUrl("public", file.storageKey, file.name),
		expiresInSeconds: DOWNLOAD_SECONDS,
	};
}

export async function downloadFile(ctx: ServiceCtx, input: unknown) {
	const { id } = parseInput(UploadParams, input);

	return ctx.db.transaction(async (tx) => issueLink(tx, ctx, await ownFile(tx, ctx, id)));
}

/** Somebody else's file. Needs its own permission, a reason and, usually, a second person. */
export async function openOthersFile(ctx: ServiceCtx, input: unknown) {
	const { id, reason } = parseInput(OpenOthersInput, input);
	const [file] = await ctx.db
		.select()
		.from(files)
		.where(and(eq(files.id, id), present()));

	if (!file || !ctx.actor?.access.departmentIds.includes(file.departmentId)) throw notFound();

	await authorize(ctx, "files.open_others", file.departmentId);

	await requireScanned(ctx.db, file);

	const approval = await requireFileApproval(ctx, file, reason);

	if (approval.pending) return { pending: true as const, approvalId: approval.id };

	const link = await ctx.db.transaction((tx) =>
		issueLink(tx, ctx, file, { reason, openedAnothersFile: true }),
	);

	await tellOwner(ctx, file);

	return { pending: false as const, ...link };
}

async function tellOwner(ctx: ServiceCtx, file: FileRow): Promise<void> {
	if (!file.ownerId) return;

	const [owner] = await ctx.db
		.select({ email: users.email })
		.from(users)
		.where(eq(users.id, file.ownerId));

	if (!owner) return;

	sendMail(ctx, {
		to: owner.email,
		subject: "One of your PaperWasp files was opened",
		text: "Someone who has permission to open other people's files opened one of yours. Ask an administrator who it was and why. Both are in the audit trail.",
	});
}

/** Newest first. Other people's files show their details, not their content. */
export async function listFiles(ctx: ServiceCtx, input: unknown) {
	const {
		departmentId,
		kind,
		ownerId,
		search,
		limit = 50,
		cursor,
	} = parseInput(ListFilesInput, input);
	const self = await authorizeCaller(ctx, "files.convert", departmentId);
	const others = ownerId !== undefined && ownerId !== self.ownerId;

	if (others && !callerCan(ctx, "files.view_department", departmentId)) {
		return refuse(ctx, "files.view_department", "You can only see your own files here.");
	}

	const pattern = search && `%${search.replace(/[\\%_]/g, "\\$&")}%`;
	const rows = await ctx.db
		.select()
		.from(files)
		.where(
			and(
				eq(files.departmentId, departmentId),
				others
					? eq(files.ownerId, ownerId)
					: self.ownerId
						? eq(files.ownerId, self.ownerId)
						: eq(files.serviceAccountId, self.serviceAccountId ?? ""),
				present(),
				kind ? eq(files.kind, kind) : undefined,
				pattern ? ilike(files.name, pattern) : undefined,
				cursor
					? sql`(${files.createdAt}, ${files.id}) < (select c.created_at, c.id from files c where c.id = ${cursor})`
					: undefined,
			),
		)
		.orderBy(desc(files.createdAt), desc(files.id))
		.limit(limit);

	if (others) {
		await writeAudit(ctx.db, ctx, {
			action: "file.others_listed",
			departmentId,
			target: { type: "user", id: ownerId },
		});
	}

	const { virusScan } = await effectiveSettings(ctx.db, departmentId);

	return rows.map((file) => ({
		...fileView(file),
		isScanned: !virusScan || file.kind !== "input" || file.scannedAt !== null,
	}));
}

/** Deletes at once, without waiting for the expiry. Refused while a job needs the file. */
export async function deleteFile(ctx: ServiceCtx, input: unknown): Promise<void> {
	const { id } = parseInput(UploadParams, input);
	const [file] = await ctx.db
		.select()
		.from(files)
		.where(and(eq(files.id, id), present()));

	if (!file) throw notFound();

	const mine = owns(ctx, file) && callerCan(ctx, "files.convert", file.departmentId);

	if (!mine && !callerCan(ctx, "files.delete_others", file.departmentId)) throw notFound();

	await ctx.db.transaction(async (tx) => {
		await tx.select({ id: files.id }).from(files).where(eq(files.id, id)).for("update");
		const [inUse] = await tx
			.select({ id: tasks.id })
			.from(tasks)
			.where(
				and(
					eq(tasks.inputFileId, id),
					sql`${tasks.status} in ('waiting', 'queued', 'running')`,
				),
			)
			.limit(1);

		if (inUse) throw new AppError("CONFLICT", "A job still needs this file. Cancel it first.");

		// Hidden now; the Dispatcher removes the bytes and retries if storage is down.
		await tx
			.update(files)
			.set({ expiresAt: sql`now() - interval '1 second'` })
			.where(eq(files.id, id));
		await writeAudit(tx, ctx, {
			action: "file.deleted",
			departmentId: file.departmentId,
			target: { type: "file", id },
			detail: { kind: file.kind, ownFile: mine, by: callerOwner(ctx) },
		});
	});
}
