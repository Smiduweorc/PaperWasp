import {
	CodeInput,
	EmailInput,
	FinishChallengeInput,
	NameInput,
	SessionIdInput,
	StartConfirmInput,
} from "../../models/account";
import * as account from "../../services/account.service";
import { protectedProcedure, router } from "../trpc";
import { commitSession } from "./commitSession";

const OK = { ok: true as const };

/** Your own account. Changes to how you sign in also replace this browser's cookies. */
export const accountRouter = router({
	// trpc.account.me.query()
	me: protectedProcedure.query(({ ctx }) => account.me(ctx)),

	// trpc.account.changeName.mutate({ name })
	changeName: protectedProcedure
		.input(NameInput)
		.mutation(({ ctx, input }) => account.changeName(ctx, input)),

	// trpc.account.startConfirm.mutate({ method: "authenticator" })
	startConfirm: protectedProcedure
		.input(StartConfirmInput)
		.mutation(({ ctx, input }) => account.startConfirm(ctx, input)),

	// trpc.account.finishConfirm.mutate({ challengeId, code })
	finishConfirm: protectedProcedure
		.input(FinishChallengeInput)
		.mutation(async ({ ctx, input }) => {
			await account.finishConfirm(ctx, input);

			return OK;
		}),

	// trpc.account.startEmailChange.mutate({ email })
	startEmailChange: protectedProcedure
		.input(EmailInput)
		.mutation(({ ctx, input }) => account.startEmailChange(ctx, input)),

	// trpc.account.finishEmailChange.mutate({ challengeId, code })
	finishEmailChange: protectedProcedure
		.input(FinishChallengeInput)
		.mutation(async ({ ctx, input }) => {
			commitSession(ctx, await account.finishEmailChange(ctx, input));

			return OK;
		}),

	// trpc.account.startAuthenticator.mutate() - the only time the secret is shown
	startAuthenticator: protectedProcedure.mutation(({ ctx }) => account.startAuthenticator(ctx)),

	// trpc.account.finishAuthenticator.mutate({ code }) - returns the recovery codes once
	finishAuthenticator: protectedProcedure.input(CodeInput).mutation(async ({ ctx, input }) => {
		const { session, recoveryCodes } = await account.finishAuthenticator(ctx, input);
		commitSession(ctx, session);

		return { recoveryCodes };
	}),

	// trpc.account.removeAuthenticator.mutate()
	removeAuthenticator: protectedProcedure.mutation(async ({ ctx }) => {
		commitSession(ctx, await account.dropAuthenticator(ctx));

		return OK;
	}),

	// trpc.account.newRecoveryCodes.mutate() - returns the recovery codes once
	newRecoveryCodes: protectedProcedure.mutation(async ({ ctx }) => {
		const { session, recoveryCodes } = await account.newRecoveryCodes(ctx);
		commitSession(ctx, session);

		return { recoveryCodes };
	}),

	// trpc.account.sessions.query()
	sessions: protectedProcedure.query(({ ctx }) => account.listSessions(ctx)),

	// trpc.account.endSession.mutate({ sessionId })
	endSession: protectedProcedure.input(SessionIdInput).mutation(async ({ ctx, input }) => {
		await account.endSession(ctx, input);

		return OK;
	}),

	// trpc.account.endOtherSessions.mutate()
	endOtherSessions: protectedProcedure.mutation(({ ctx }) => account.endOtherSessions(ctx)),
});
