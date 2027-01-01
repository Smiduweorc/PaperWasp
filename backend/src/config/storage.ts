import type { StorageConfig } from "../lib/storage";
import { env } from "./env";

export const storageConfig: StorageConfig = {
	endpoints: {
		own: env.S3_ENDPOINT,
		public: env.S3_PUBLIC_ENDPOINT,
		worker: env.S3_WORKER_ENDPOINT,
	},
	region: env.S3_REGION,
	bucket: env.S3_BUCKET,
	accessKeyId: env.S3_ACCESS_KEY,
	secretAccessKey: env.S3_SECRET_KEY,
};
