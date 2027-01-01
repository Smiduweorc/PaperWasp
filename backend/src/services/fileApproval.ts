import { type } from "arktype";
import { registerAction, requestOrRun, usableApproval } from "../approvals/engine";
import type { ServiceCtx } from "./context";
import type { FileRow } from "./file.service";

const ALLOWED = { pending: false } as const;

/** Approving it changes nothing by itself: it lets the requester open the file for an hour. */
const openOthers = registerAction({
	name: "file.open_others",
	schema: type({ fileId: "string.uuid", departmentId: "string.uuid" }),
	needs: ({ departmentId }) => [{ permission: "files.open_others", departmentId }],
	usableForMs: 60 * 60_000,
	execute: async () => ALLOWED,
});

export async function requireFileApproval(
	ctx: ServiceCtx,
	file: FileRow,
	reason: string,
): Promise<{ pending: false } | { pending: true; id: string }> {
	const input = { fileId: file.id, departmentId: file.departmentId };
	const requestedById = ctx.actor?.id ?? "";

	if (await usableApproval(ctx.db, { action: openOthers.name, input, requestedById })) {
		return ALLOWED;
	}

	const result = await requestOrRun(ctx, openOthers, input, reason);

	return "approvalId" in result ? { pending: true, id: result.approvalId } : result;
}
