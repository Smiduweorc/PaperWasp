import { type } from "arktype";
import {
	accessTokenProfile,
	importKey,
	JWTError,
	type JWTErrorCode,
	jwtVerify,
	newAccessToken,
} from "lacewing";
import { env, requireEnv } from "../config/env";
import type { Database } from "../db";
import { AppError } from "../lib/errors";
import type { Logger } from "../lib/logger";
import { ACCESS_TOKEN_LEEWAY_SECONDS, ACCESS_TOKEN_SECONDS } from "./lifetimes";
import { revocationStore } from "./revocation";

let importedKey: ReturnType<typeof importKey> | undefined;

/** Imported on first use, so a module that only reaches this file needs no real secret. */
function signingKey(): ReturnType<typeof importKey> {
	importedKey ??= importKey(requireEnv("JWT_SECRET"), "HS256");

	return importedKey;
}

async function profile(db: Database) {
	return accessTokenProfile({
		issuer: env.JWT_ISSUER,
		audience: env.JWT_AUDIENCE,
		algorithms: ["HS256"],
		keys: await signingKey(),
		maxTokenAge: ACCESS_TOKEN_SECONDS,
		maxClockSkew: ACCESS_TOKEN_LEEWAY_SECONDS,
		revocation: revocationStore(db),
	});
}

/** No email or permissions: those are read per request, so a change counts at once. */
const Claims = type({ sub: "string.uuid", sid: "string.uuid", jti: "string > 0" });

export interface TokenIdentity {
	userId: string;
	sessionId: string;
}

export async function signAccessToken(
	{ userId, sessionId }: TokenIdentity,
	jti: string,
): Promise<string> {
	return newAccessToken()
		.issuer(env.JWT_ISSUER)
		.audience(env.JWT_AUDIENCE)
		.subject(userId)
		.jwtId(jti)
		.claim("sid", sessionId)
		.expiresIn(ACCESS_TOKEN_SECONDS)
		.sign(await signingKey());
}

/** Signs once, so a weak JWT_SECRET or a lifetime over lacewing's cap stops the boot. */
export async function checkTokenConfig(): Promise<void> {
	const nobody = "00000000-0000-4000-8000-000000000000";

	await signAccessToken({ userId: nobody, sessionId: nobody }, nobody);
}

/** Why a token was refused: lacewing's code, or a valid token whose claims are not ours. */
type TokenRejection = JWTErrorCode | "UNEXPECTED_CLAIMS";

/**
 * Who a token belongs to, or null when it is refused. The reason goes to the log only, so
 * a client cannot probe which check it failed.
 *
 * `readToken` runs in here because parseBearer refuses with a JWTError too.
 */
export async function verifyAccessToken(
	db: Database,
	log: Logger,
	readToken: () => string | undefined,
): Promise<TokenIdentity | null> {
	// Outside the try: a key that will not import is not the caller's bad token.
	const expected = await profile(db);

	const refuse = (code: TokenRejection, claim?: string): null => {
		log.info({ event: "token.rejected", code, claim }, "access token refused");

		return null;
	};

	try {
		const token = readToken();

		if (token === undefined) return null;

		const { payload } = await jwtVerify(token, expected);
		const claims = Claims(payload);

		if (claims instanceof type.errors) return refuse("UNEXPECTED_CLAIMS");

		return { userId: claims.sub, sessionId: claims.sid };
	} catch (error) {
		if (!(error instanceof JWTError)) throw error;

		// We cannot tell whether the token was revoked. Answering "signed out" would hide
		// a database outage and make the browser drop a good session.
		if (error.code === "REVOCATION_CHECK_FAILED") {
			log.error({ event: "token.revocation_check_failed", err: error }, "cannot check token");

			throw new AppError("UNAVAILABLE", "Sign-in cannot be checked right now. Try again.");
		}

		return refuse(error.code, error.claim);
	}
}
