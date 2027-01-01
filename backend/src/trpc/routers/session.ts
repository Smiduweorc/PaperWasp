import { refreshSession } from "../../auth/sessions";
import { clearedCookies } from "../../http/cookies";
import { FinishChallengeInput, StartSignInInput } from "../../models/account";
import { finishSignIn, signOut, startSignIn } from "../../services/signIn.service";
import { protectedProcedure, publicProcedure, router } from "../trpc";
import { commitSession } from "./commitSession";

const OK = { ok: true as const };

export const sessionRouter = router({
	// trpc.session.start.mutate({ email, method: "email" })
	start: publicProcedure
		.input(StartSignInInput)
		.mutation(({ ctx, input }) => startSignIn(ctx, input)),

	// trpc.session.finish.mutate({ challengeId, code }) - sets the cookies
	finish: publicProcedure.input(FinishChallengeInput).mutation(async ({ ctx, input }) => {
		commitSession(ctx, await finishSignIn(ctx, input));

		return OK;
	}),

	// trpc.session.refresh.mutate() - the refresh token comes from its cookie
	refresh: publicProcedure.mutation(async ({ ctx }) => {
		commitSession(ctx, await refreshSession(ctx, ctx.refreshToken));

		return OK;
	}),

	// trpc.session.end.mutate()
	end: protectedProcedure.mutation(async ({ ctx }) => {
		await signOut(ctx);
		for (const cookie of clearedCookies()) ctx.resHeaders.append("set-cookie", cookie);

		return OK;
	}),
});
