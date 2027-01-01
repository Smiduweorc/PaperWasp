import * as models from "../../models/approval";
import * as approvals from "../../services/approval.service";
import { protectedProcedure, router } from "../trpc";

// trpc.approvals.*
export const approvalsRouter = router({
	list: protectedProcedure
		.input(models.ListApprovalsInput)
		.query(({ ctx, input }) => approvals.listApprovals(ctx, input)),
	byId: protectedProcedure
		.input(models.ApprovalInput)
		.query(({ ctx, input }) => approvals.getApproval(ctx, input)),
	approve: protectedProcedure
		.input(models.ApproveInput)
		.mutation(({ ctx, input }) => approvals.approve(ctx, input)),
	refuse: protectedProcedure
		.input(models.RefuseInput)
		.mutation(({ ctx, input }) => approvals.refuse(ctx, input)),
	withdraw: protectedProcedure
		.input(models.ApprovalInput)
		.mutation(({ ctx, input }) => approvals.withdraw(ctx, input)),
});
