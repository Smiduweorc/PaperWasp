import {
	BucketAlreadyOwnedByYou,
	CreateBucketCommand,
	HeadBucketCommand,
	PutBucketCorsCommand,
	S3Client,
} from "@aws-sdk/client-s3";
import { archiveFrom } from "../audit/config";
import { env } from "../config/env";
import { logger } from "../lib/logger";

/**
 * Creates the bucket and lets the web app upload to it, and the audit archive when its
 * settings are given. Safe to run again. Afterwards no process needs the right to create one.
 */
const Bucket = env.S3_BUCKET;
const client = new S3Client({
	endpoint: env.S3_ENDPOINT,
	region: env.S3_REGION,
	forcePathStyle: true,
	credentials: { accessKeyId: env.S3_ACCESS_KEY, secretAccessKey: env.S3_SECRET_KEY },
	requestChecksumCalculation: "WHEN_REQUIRED",
	responseChecksumValidation: "WHEN_REQUIRED",
});

try {
	await client.send(new HeadBucketCommand({ Bucket }));
} catch {
	await client.send(new CreateBucketCommand({ Bucket })).catch((error: unknown) => {
		if (!(error instanceof BucketAlreadyOwnedByYou)) throw error;
	});
}

await client.send(
	new PutBucketCorsCommand({
		Bucket,
		CORSConfiguration: {
			CORSRules: [
				{
					AllowedOrigins: env.CORS_ORIGIN.split(",").map((origin) => origin.trim()),
					AllowedMethods: ["GET", "PUT"],
					AllowedHeaders: ["content-type"],
					ExposeHeaders: ["ETag"],
					MaxAgeSeconds: 3_600,
				},
			],
		},
	}),
);
await archiveFrom(env)?.prepare();
logger.info({ bucket: Bucket }, "buckets ready");
