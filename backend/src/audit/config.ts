import type { Env } from "../config/env";
import { type Archive, s3Archive } from "./archive";
import { localSigner, type PublicKeys, readPublicKeys } from "./seal";

/** Undefined when this process was not given the archive. */
export function archiveFrom(env: Env) {
	const {
		AUDIT_S3_ENDPOINT: endpoint,
		AUDIT_S3_ACCESS_KEY: accessKeyId,
		AUDIT_S3_SECRET_KEY: secretAccessKey,
		AUDIT_BUCKET: bucket,
	} = env;

	if (!endpoint || !accessKeyId || !secretAccessKey || !bucket) return undefined;

	return s3Archive({
		endpoint,
		region: env.AUDIT_S3_REGION,
		bucket,
		accessKeyId,
		secretAccessKey,
		keepDays: env.AUDIT_KEEP_DAYS,
	});
}

/** What checking the seals needs. Undefined when this process was not given it. */
export function verifierFrom(env: Env): { archive: Archive; keys: PublicKeys } | undefined {
	const archive = archiveFrom(env);

	if (!archive || env.AUDIT_PUBLIC_KEYS.length === 0) return undefined;

	return { archive, keys: readPublicKeys(env.AUDIT_PUBLIC_KEYS) };
}

export function sealerFrom(env: Env) {
	const archive = archiveFrom(env);

	if (!archive || !env.AUDIT_SIGNING_KEY) {
		throw new Error(
			"The Audit sealer needs AUDIT_S3_ENDPOINT, AUDIT_S3_ACCESS_KEY, AUDIT_S3_SECRET_KEY, AUDIT_BUCKET and AUDIT_SIGNING_KEY",
		);
	}

	const signer = localSigner(env.AUDIT_SIGNING_KEY);

	return {
		archive,
		signer,
		keys: readPublicKeys([signer.publicKey, ...env.AUDIT_PUBLIC_KEYS]),
	};
}
