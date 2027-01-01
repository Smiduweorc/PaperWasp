import type { IssuedSession } from "../../auth/sessions";
import { cookiesForSession } from "../../http/cookies";
import type { Context } from "../context";

/** Tokens leave in httpOnly cookies only, never in a body where a script could read them. */
export function commitSession(ctx: Context, session: IssuedSession): void {
	for (const cookie of cookiesForSession(session)) ctx.resHeaders.append("set-cookie", cookie);
}
