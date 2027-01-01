import * as fileModels from "../../models/files";
import * as operationModels from "../../models/operation";
import * as accountModels from "../../models/serviceAccounts";
import * as keys from "../../services/apiKey.service";
import { attention } from "../../services/attention.service";
import * as files from "../../services/file.service";
import * as jobs from "../../services/job.service";
import * as operation from "../../services/operation.service";
import * as accounts from "../../services/serviceAccount.service";
import { protectedProcedure, router } from "../trpc";

// trpc.files.*
export const filesRouter = router({
	createUpload: protectedProcedure
		.input(fileModels.CreateUploadInput)
		.mutation(({ ctx, input }) => files.createUpload(ctx, input)),
	resumeUpload: protectedProcedure
		.input(fileModels.UploadParams)
		.query(({ ctx, input }) => files.resumeUpload(ctx, input)),
	completeUpload: protectedProcedure
		.input(fileModels.CompleteUploadCall)
		.mutation(({ ctx, input }) => files.completeUpload(ctx, input)),
	list: protectedProcedure
		.input(fileModels.ListFilesInput)
		.query(({ ctx, input }) => files.listFiles(ctx, input)),
	download: protectedProcedure
		.input(fileModels.UploadParams)
		.mutation(({ ctx, input }) => files.downloadFile(ctx, input)),
	delete: protectedProcedure
		.input(fileModels.UploadParams)
		.mutation(({ ctx, input }) => files.deleteFile(ctx, input)),
});

// trpc.files.* in the admin panel
export const reviewRouter = router({
	openOthers: protectedProcedure
		.input(fileModels.OpenOthersInput)
		.mutation(({ ctx, input }) => files.openOthersFile(ctx, input)),
});

// trpc.jobs.*
export const jobsRouter = router({
	create: protectedProcedure
		.input(fileModels.CreateJobCall)
		.mutation(({ ctx, input }) => jobs.createJob(ctx, input)),
	list: protectedProcedure
		.input(fileModels.ListJobsInput)
		.query(({ ctx, input }) => jobs.listJobs(ctx, input)),
	byId: protectedProcedure
		.input(fileModels.JobParams)
		.query(({ ctx, input }) => jobs.getJob(ctx, input)),
	tasks: protectedProcedure
		.input(fileModels.ListTasksInput)
		.query(({ ctx, input }) => jobs.listTasks(ctx, input)),
	cancel: protectedProcedure
		.input(fileModels.CancelJobInput)
		.mutation(({ ctx, input }) => jobs.cancelJob(ctx, input)),
});

// trpc.operation.*
export const operationRouter = router({
	overview: protectedProcedure.query(({ ctx }) => operation.overview(ctx)),
	attention: protectedProcedure.query(({ ctx }) => attention(ctx)),
	tasks: protectedProcedure
		.input(operationModels.SearchTasksInput)
		.query(({ ctx, input }) => operation.searchTasks(ctx, input)),
	taskHistory: protectedProcedure
		.input(operationModels.TaskInput)
		.query(({ ctx, input }) => operation.taskHistory(ctx, input)),
	retry: protectedProcedure
		.input(operationModels.RetryInput)
		.mutation(({ ctx, input }) => operation.retryTask(ctx, input)),
	pause: protectedProcedure
		.input(operationModels.PauseInput)
		.mutation(({ ctx, input }) => operation.pauseFamily(ctx, input)),
	resume: protectedProcedure
		.input(operationModels.PauseInput)
		.mutation(({ ctx, input }) => operation.resumeFamily(ctx, input)),
});

// trpc.serviceAccounts.*
export const serviceAccountsRouter = router({
	list: protectedProcedure
		.input(accountModels.DepartmentScope)
		.query(({ ctx, input }) => accounts.listServiceAccounts(ctx, input)),
	create: protectedProcedure
		.input(accountModels.CreateAccountInput)
		.mutation(({ ctx, input }) => accounts.createServiceAccount(ctx, input)),
	disable: protectedProcedure
		.input(accountModels.AccountInput)
		.mutation(({ ctx, input }) => accounts.disableServiceAccount(ctx, input)),
	createKey: protectedProcedure
		.input(accountModels.CreateServiceKeyInput)
		.mutation(({ ctx, input }) => accounts.createServiceKey(ctx, input)),
});

const changeKeys = {
	update: protectedProcedure
		.input(accountModels.UpdateKeyInput)
		.mutation(({ ctx, input }) => keys.updateKey(ctx, input)),
	revoke: protectedProcedure
		.input(accountModels.KeyInput)
		.mutation(({ ctx, input }) => keys.revokeKey(ctx, input)),
};

// trpc.apiKeys.*: a person's own keys. The last three also work on service account keys.
export const apiKeysRouter = router({
	...changeKeys,
	list: protectedProcedure.query(({ ctx }) => keys.listOwnKeys(ctx)),
	create: protectedProcedure
		.input(accountModels.CreateKeyInput)
		.mutation(({ ctx, input }) => keys.createOwnKey(ctx, input)),
	regenerate: protectedProcedure
		.input(accountModels.RegenerateKeyInput)
		.mutation(({ ctx, input }) => keys.regenerateKey(ctx, input)),
});

// trpc.apiKeys.* in the admin panel: other people's keys
export const personKeysRouter = router({
	...changeKeys,
	ofPerson: protectedProcedure
		.input(accountModels.PersonKeysInput)
		.query(({ ctx, input }) => keys.listPersonKeys(ctx, input)),
	block: protectedProcedure
		.input(accountModels.BlockKeysInput)
		.mutation(({ ctx, input }) => keys.blockKeys(ctx, input)),
});
