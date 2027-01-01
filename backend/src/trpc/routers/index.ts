import { mergeRouters, router } from "../trpc";
import { accountRouter } from "./account";
import {
	auditRouter,
	departmentsRouter,
	newDepartmentRouter,
	peopleRouter,
	rolesRouter,
} from "./admin";
import { approvalsRouter } from "./approvals";
import { healthRouter } from "./health";
import { sessionRouter } from "./session";
import { settingsRouter } from "./settings";
import { usageRouter } from "./usage";
import { webhooksRouter } from "./webhooks";
import {
	apiKeysRouter,
	filesRouter,
	jobsRouter,
	operationRouter,
	personKeysRouter,
	reviewRouter,
	serviceAccountsRouter,
} from "./work";

const departments = mergeRouters(departmentsRouter, newDepartmentRouter);
/** Both parts share two procedures, and mergeRouters refuses a name that comes twice. */
const allKeysRouter = router({ ...apiKeysRouter._def.record, ...personKeysRouter._def.record });
const shared = {
	account: accountRouter,
	health: healthRouter,
	session: sessionRouter,
	settings: settingsRouter,
	usage: usageRouter,
};
const work = {
	jobs: jobsRouter,
	serviceAccounts: serviceAccountsRouter,
	webhooks: webhooksRouter,
};
const administration = {
	approvals: approvalsRouter,
	audit: auditRouter,
	operation: operationRouter,
	people: peopleRouter,
	roles: rolesRouter,
};

export const appRouter = router({
	...shared,
	...work,
	...administration,
	departments,
	apiKeys: allKeysRouter,
	files: mergeRouters(filesRouter, reviewRouter),
});

/**
 * The user app and the admin panel run as separate processes with separate database roles.
 * A procedure that is not in a surface does not exist there, whatever the caller may do.
 */
export const surfaces = {
	all: appRouter,
	user: router({
		...shared,
		...work,
		apiKeys: apiKeysRouter,
		departments: departmentsRouter,
		files: filesRouter,
	}),
	admin: router({
		...shared,
		...administration,
		apiKeys: personKeysRouter,
		departments,
		files: reviewRouter,
	}),
};

/** A type only, so no server code reaches the browser. */
export type AppRouter = typeof appRouter;
