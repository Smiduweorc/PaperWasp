import {
	CreateBucketCommand,
	GetObjectCommand,
	GetObjectLockConfigurationCommand,
	HeadBucketCommand,
	HeadObjectCommand,
	NoSuchKey,
	NotFound,
	PutObjectCommand,
	S3Client,
	S3ServiceException,
} from "@aws-sdk/client-s3";

const TIMEOUT_MS = 30_000;
const DAY_MS = 24 * 60 * 60_000;

export interface ArchivedFile {
	text: string;
	storedAt: Date;
	/** Nobody can delete it before its period ends. */
	locked: boolean;
}

export interface Archive {
	/** Undefined when there is no such file. */
	get(name: string): Promise<ArchivedFile | undefined>;
	/** Never replaces a file: false when one with this name exists. */
	put(name: string, text: string): Promise<boolean>;
}

export interface ArchiveConfig {
	endpoint: string;
	region: string;
	bucket: string;
	accessKeyId: string;
	secretAccessKey: string;
	keepDays: number;
}

/** A bucket with Object Lock. In compliance mode nobody can delete a file early. */
export function s3Archive(config: ArchiveConfig): Archive & { prepare(): Promise<void> } {
	const { bucket: Bucket } = config;
	const client = new S3Client({
		endpoint: config.endpoint,
		region: config.region,
		forcePathStyle: true,
		credentials: config,
		maxAttempts: 2,
		// Other S3 services do not know the SDK's newer default checksums.
		requestChecksumCalculation: "WHEN_REQUIRED",
		responseChecksumValidation: "WHEN_REQUIRED",
	});
	const limit = () => ({ abortSignal: AbortSignal.timeout(TIMEOUT_MS) });

	/** Some S3-compatible services accept the lock and ignore it, so each file is checked. */
	async function requireLocked(Key: string): Promise<void> {
		const { ObjectLockMode } = await client.send(
			new HeadObjectCommand({ Bucket, Key }),
			limit(),
		);

		if (ObjectLockMode !== "COMPLIANCE") {
			throw new Error(`The archive stored ${Key} without a compliance lock`);
		}
	}

	return {
		async get(Key) {
			try {
				const { Body, LastModified, ObjectLockMode } = await client.send(
					new GetObjectCommand({ Bucket, Key }),
					limit(),
				);

				if (!Body || !LastModified) throw new Error(`The archive returned no ${Key}`);

				return {
					text: await Body.transformToString("utf-8"),
					storedAt: LastModified,
					locked: ObjectLockMode === "COMPLIANCE",
				};
			} catch (error) {
				if (error instanceof NoSuchKey) return undefined;

				throw error;
			}
		},

		async put(Key, text) {
			try {
				await client.send(
					new PutObjectCommand({
						Bucket,
						Key,
						Body: text,
						ContentType: "application/x-ndjson",
						IfNoneMatch: "*",
						ObjectLockMode: "COMPLIANCE",
						ObjectLockRetainUntilDate: new Date(Date.now() + config.keepDays * DAY_MS),
					}),
					limit(),
				);
			} catch (error) {
				if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 412) {
					return false;
				}

				throw error;
			}

			await requireLocked(Key);

			return true;
		},

		/** Makes the bucket when it is missing, and refuses one that cannot lock. */
		async prepare() {
			try {
				await client.send(new HeadBucketCommand({ Bucket }), limit());
			} catch (error) {
				if (!(error instanceof NotFound)) throw error;

				// Object Lock can only be counted on when a bucket is made with it.
				await client.send(
					new CreateBucketCommand({ Bucket, ObjectLockEnabledForBucket: true }),
					limit(),
				);
			}

			const { ObjectLockConfiguration } = await client.send(
				new GetObjectLockConfigurationCommand({ Bucket }),
				limit(),
			);

			if (ObjectLockConfiguration?.ObjectLockEnabled !== "Enabled") {
				throw new Error(`The bucket ${Bucket} has no Object Lock`);
			}
		},
	};
}
