import { asc, eq, inArray } from "drizzle-orm";
import { authorize } from "../auth/authorize";
import { apiKeys, serviceAccounts } from "../db/schema";
import { AppError, isUniqueViolation, parseInput } from "../lib/errors";
import {
	AccountInput,
	CreateAccountInput,
	CreateServiceKeyInput,
	DepartmentScope,
} from "../models/serviceAccounts";
import { insertKey, keyView, requireAllowed } from "./apiKey.service";
import { writeAudit } from "./audit.service";
import type { ServiceCtx } from "./context";
import { serviceKeyApproval, tellLeads } from "./serviceKeyApproval";

type AccountRow = typeof serviceAccounts.$inferSelect;
async function accountOf(ctx: ServiceCtx, id: string): Promise<AccountRow> {
	const [account] = await ctx.db.select().from(serviceAccounts).where(eq(serviceAccounts.id, id));

	if (!account) throw new AppError("NOT_FOUND", "There is no such service account.");

	await authorize(ctx, "department.service_accounts", account.departmentId);

	return account;
}

export async function listServiceAccounts(ctx: ServiceCtx, input: unknown) {
	const { departmentId } = parseInput(DepartmentScope, input);

	await authorize(ctx, "department.service_accounts", departmentId);

	const accounts = await ctx.db
		.select()
		.from(serviceAccounts)
		.where(eq(serviceAccounts.departmentId, departmentId))
		.orderBy(asc(serviceAccounts.name));

	if (accounts.length === 0) return [];

	const keys = await ctx.db
		.select()
		.from(apiKeys)
		.where(
			inArray(
				apiKeys.serviceAccountId,
				accounts.map((account) => account.id),
			),
		)
		.orderBy(asc(apiKeys.createdAt));

	return accounts.map((account) => ({
		...account,
		keys: keys.filter((key) => key.serviceAccountId === account.id).map(keyView),
	}));
}

export async function createServiceAccount(ctx: ServiceCtx, input: unknown) {
	const values = parseInput(CreateAccountInput, input);

	await authorize(ctx, "department.service_accounts", values.departmentId);

	try {
		return await ctx.db.transaction(async (tx) => {
			const [account] = await tx.insert(serviceAccounts).values(values).returning();

			if (!account) throw new AppError("INTERNAL", "Insert returned no row");

			await writeAudit(tx, ctx, {
				action: "service_account.created",
				departmentId: values.departmentId,
				target: { type: "service_account", id: account.id },
				detail: { name: values.name },
			});

			return account;
		});
	} catch (error) {
		if (isUniqueViolation(error)) {
			throw new AppError("CONFLICT", "Another service account here has that name.");
		}

		throw error;
	}
}

/** Its keys stop working at once. */
export async function disableServiceAccount(ctx: ServiceCtx, input: unknown): Promise<void> {
	const { serviceAccountId } = parseInput(AccountInput, input);
	const account = await accountOf(ctx, serviceAccountId);

	await ctx.db.transaction(async (tx) => {
		await tx
			.update(serviceAccounts)
			.set({ disabledAt: new Date() })
			.where(eq(serviceAccounts.id, account.id));
		await writeAudit(tx, ctx, {
			action: "service_account.disabled",
			departmentId: account.departmentId,
			target: { type: "service_account", id: account.id },
		});
	});
}

/** `key` is in this answer only. Nobody can read it again. */
export async function createServiceKey(ctx: ServiceCtx, input: unknown) {
	const { serviceAccountId, ...values } = parseInput(CreateServiceKeyInput, input);
	const { departmentId } = await accountOf(ctx, serviceAccountId);

	requireAllowed(ctx, values.permissions, departmentId);

	const account = { serviceAccountId, departmentId };
	const { waiting, approvalId } = await serviceKeyApproval(ctx, account);
	if (waiting) return waiting;

	const key = await ctx.db.transaction((tx) =>
		insertKey(tx, ctx, { ...account, userId: null, approvalId }, values),
	);
	await tellLeads(ctx, departmentId, key.name);

	return key;
}
