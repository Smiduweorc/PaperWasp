import { type } from "arktype";
import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import {
	type PendingApproval,
	registerAction,
	requestOrRun,
	usableApproval,
} from "../approvals/engine";
import { requireActor, requireRecentCode } from "../auth/authorize";
import type { Permission } from "../auth/permissions";
import { env } from "../config/env";
import { departmentMembers, departments, serviceAccounts, users } from "../db/schema";
import { type ServiceCtx, sendMail } from "./context";

/** Approving it makes no key, which only the requester may see. They have an hour to make it. */
const newServiceKey = registerAction({
	name: "service_account.new_key",
	schema: type({ serviceAccountId: "string.uuid", departmentId: "string.uuid" }),
	needs: ({ departmentId }) => [{ permission: "department.service_accounts", departmentId }],
	usableForMs: 60 * 60_000,
	execute: async () => ({}),
});

/** Either the request that has to be approved first, or the approval this key uses up. */
interface KeyApproval {
	waiting?: PendingApproval;
	approvalId?: string;
}

/**
 * A key opens all files of its service account, also those that arrive later. So nobody makes
 * one alone: a lead could be an administrator's second account, and an account without files
 * will get some.
 */
export async function serviceKeyApproval(
	ctx: ServiceCtx,
	account: { serviceAccountId: string | null; departmentId: string },
): Promise<KeyApproval> {
	const actor = requireActor(ctx.actor);
	const { departmentId, serviceAccountId } = account;
	requireRecentCode(actor);

	if (!serviceAccountId) return {};

	const input = { serviceAccountId, departmentId };
	const asked = { action: newServiceKey.name, input, requestedById: actor.id };

	const approval = await usableApproval(ctx.db, asked);
	if (approval) return { approvalId: approval.id };

	const [found] = await ctx.db
		.select({ name: serviceAccounts.name })
		.from(serviceAccounts)
		.where(eq(serviceAccounts.id, serviceAccountId));
	const reason = `A new key for the service account "${found?.name}"`;
	const result = await requestOrRun(ctx, newServiceKey, input, reason);

	return "approvalId" in result ? { waiting: result } : {};
}

const LEADS_MAX = 50;

/** Whoever approves may not know the department. Its own leads notice a key nobody needs. */
export async function tellLeads(ctx: ServiceCtx, departmentId: string, keyName: string) {
	const actor = requireActor(ctx.actor);
	const wanted: Permission = "department.service_accounts";
	const leads = await ctx.db
		.selectDistinct({ email: users.email, department: departments.name })
		.from(departmentMembers)
		.innerJoin(users, eq(users.id, departmentMembers.userId))
		.innerJoin(departments, eq(departments.id, departmentMembers.departmentId))
		.where(
			and(
				eq(departmentMembers.departmentId, departmentId),
				ne(users.id, actor.id),
				isNull(users.disabledAt),
				sql`(exists (
					select from user_roles ur join roles r on r.id = ur.role_id
					where ur.user_id = ${users.id} and r.permissions && ${sql`array[${wanted}, 'administrator']`}
				) or exists (
					select from department_overrides o
					where o.department_id = ${departmentMembers.departmentId}
						and ${wanted} = any(o.allow)
						and (o.user_id = ${users.id} or o.role_id in (
							select ur.role_id from user_roles ur where ur.user_id = ${users.id}))
				))`,
			),
		)
		.orderBy(asc(users.email))
		.limit(LEADS_MAX);

	for (const { email, department } of leads) {
		sendMail(ctx, {
			to: email,
			subject: "A new key for a service account",
			text: `${actor.email} made the key "${keyName}" for a service account of the department "${department}". It opens all files of that account. If you did not expect this, revoke the key and tell an administrator:\n\n${env.APP_URL}/department/api-keys`,
		});
	}
}
