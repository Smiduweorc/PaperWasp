import {
	AbortMultipartUploadCommand,
	CompleteMultipartUploadCommand,
	CreateMultipartUploadCommand,
	DeleteObjectCommand,
	GetObjectCommand,
	HeadObjectCommand,
	ListPartsCommand,
	NoSuchUpload,
	NotFound,
	S3Client,
	UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export interface Part {
	number: number;
	etag: string;
}
export interface PartUrl {
	number: number;
	size: number;
	url: string;
}

/** Who will use a signed URL. Each may reach the storage under another name. */
export type Audience = "public" | "worker";

export const PART_BYTES = 64 * 1024 * 1024;
const UPLOAD_SECONDS = 60 * 60;
export const DOWNLOAD_SECONDS = 60;
const TIMEOUT_MS = 10_000;

export interface Storage {
	startUpload(key: string): Promise<string>;
	/** One URL per part. Each accepts exactly its size, so nobody can store more. */
	partUrls(audience: Audience, key: string, uploadId: string, size: number): Promise<PartUrl[]>;
	uploadedParts(key: string, uploadId: string): Promise<Part[]>;
	/** Safe to repeat: an upload that was completed before counts as completed. */
	finishUpload(key: string, uploadId: string, parts: readonly Part[]): Promise<void>;
	abortUpload(key: string, uploadId: string): Promise<void>;
	size(key: string): Promise<number | undefined>;
	firstBytes(key: string, count: number): Promise<Uint8Array>;
	downloadUrl(audience: Audience, key: string, fileName: string): Promise<string>;
	remove(key: string): Promise<void>;
}

export interface StorageConfig {
	endpoints: { own: string } & Record<Audience, string>;
	region: string;
	bucket: string;
	accessKeyId: string;
	secretAccessKey: string;
}

/** RFC 6266, with the plain form for old clients. No quotes or control characters survive. */
export function attachment(fileName: string): string {
	const plain = fileName.replace(/[^\x20-\x7e]|["\\%]/g, "_");

	return `attachment; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

export function partSizes(size: number): number[] {
	const count = Math.max(1, Math.ceil(size / PART_BYTES));

	return Array.from({ length: count }, (_, i) => Math.min(PART_BYTES, size - i * PART_BYTES));
}

export function s3Storage(config: StorageConfig): Storage {
	const { bucket: Bucket } = config;
	const client = (endpoint: string) =>
		new S3Client({
			endpoint,
			region: config.region,
			forcePathStyle: true,
			credentials: config,
			maxAttempts: 2,
			// Other S3 services do not know the SDK's newer default checksums.
			requestChecksumCalculation: "WHEN_REQUIRED",
			responseChecksumValidation: "WHEN_REQUIRED",
		});
	const own = client(config.endpoints.own);
	const signers = {
		public: client(config.endpoints.public),
		worker: client(config.endpoints.worker),
	};
	const limit = () => ({ abortSignal: AbortSignal.timeout(TIMEOUT_MS) });

	async function size(Key: string): Promise<number | undefined> {
		try {
			return (await own.send(new HeadObjectCommand({ Bucket, Key }), limit())).ContentLength;
		} catch (error) {
			if (error instanceof NotFound) return undefined;

			throw error;
		}
	}

	return {
		size,
		async startUpload(Key) {
			const { UploadId } = await own.send(
				new CreateMultipartUploadCommand({
					Bucket,
					Key,
					ContentType: "application/octet-stream",
				}),
				limit(),
			);

			if (!UploadId) throw new Error("The storage returned no upload id");

			return UploadId;
		},
		partUrls: (audience, Key, UploadId, total) =>
			Promise.all(
				partSizes(total).map(async (ContentLength, index) => ({
					number: index + 1,
					size: ContentLength,
					url: await getSignedUrl(
						signers[audience],
						new UploadPartCommand({
							Bucket,
							Key,
							UploadId,
							PartNumber: index + 1,
							ContentLength,
						}),
						{ expiresIn: UPLOAD_SECONDS, signableHeaders: new Set(["content-length"]) },
					),
				})),
			),
		async uploadedParts(Key, UploadId) {
			const { Parts = [] } = await own.send(
				new ListPartsCommand({ Bucket, Key, UploadId, MaxParts: 1000 }),
				limit(),
			);

			return Parts.flatMap(({ PartNumber: number, ETag: etag }) =>
				number && etag ? [{ number, etag }] : [],
			);
		},
		async finishUpload(Key, UploadId, parts) {
			const Parts = parts.map(({ number, etag }) => ({ PartNumber: number, ETag: etag }));

			try {
				await own.send(
					new CompleteMultipartUploadCommand({
						Bucket,
						Key,
						UploadId,
						MultipartUpload: { Parts },
					}),
					{ abortSignal: AbortSignal.timeout(6 * TIMEOUT_MS) },
				);
			} catch (error) {
				if (error instanceof NoSuchUpload && (await size(Key)) !== undefined) return;

				throw error;
			}
		},
		async abortUpload(Key, UploadId) {
			try {
				await own.send(new AbortMultipartUploadCommand({ Bucket, Key, UploadId }), limit());
			} catch (error) {
				if (!(error instanceof NoSuchUpload)) throw error;
			}
		},
		async firstBytes(Key, count) {
			const { Body } = await own.send(
				new GetObjectCommand({ Bucket, Key, Range: `bytes=0-${count - 1}` }),
				limit(),
			);

			return Body ? await Body.transformToByteArray() : new Uint8Array();
		},
		downloadUrl: (audience, Key, fileName) =>
			getSignedUrl(
				signers[audience],
				new GetObjectCommand({
					Bucket,
					Key,
					ResponseContentDisposition: attachment(fileName),
					// Never the real type, so that no browser renders a converted page.
					ResponseContentType: "application/octet-stream",
				}),
				{ expiresIn: audience === "worker" ? UPLOAD_SECONDS : DOWNLOAD_SECONDS },
			),
		async remove(Key) {
			await own.send(new DeleteObjectCommand({ Bucket, Key }), limit());
		},
	};
}
