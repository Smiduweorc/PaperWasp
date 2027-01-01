import { CallersInput, StorageInput, SummaryInput, UsageRange } from "../../models/usage";
import * as usage from "../../services/usage.service";
import { protectedProcedure, router } from "../trpc";

// trpc.usage.*
export const usageRouter = router({
	summary: protectedProcedure
		.input(SummaryInput)
		.query(({ ctx, input }) => usage.usageSummary(ctx, input)),
	callers: protectedProcedure
		.input(CallersInput)
		.query(({ ctx, input }) => usage.usageByCaller(ctx, input)),
	departments: protectedProcedure
		.input(UsageRange)
		.query(({ ctx, input }) => usage.usageByDepartment(ctx, input)),
	storage: protectedProcedure
		.input(StorageInput)
		.query(({ ctx, input }) => usage.storageOverTime(ctx, input)),
});
