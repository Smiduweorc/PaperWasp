import { Elysia } from "elysia";
import type { AppDeps } from "../app";
import { CompleteUploadInput, CreateUploadInput, UploadParams } from "../models/files";
import * as files from "../services/file.service";
import { restContext } from "./context";
import { REST_PREFIX } from "./prefix";

export function fileRoutes(deps: AppDeps) {
	return (
		new Elysia({ prefix: REST_PREFIX })
			.use(restContext(deps))

			// POST /api/v1/uploads
			.post(
				"/uploads",
				({ ctx, body, set }) => {
					set.status = 201;

					return files.createUpload(ctx, body);
				},
				{ body: CreateUploadInput, signedIn: true },
			)

			// GET /api/v1/uploads/{id}/parts
			.get("/uploads/:id/parts", ({ ctx, params }) => files.resumeUpload(ctx, params), {
				params: UploadParams,
				signedIn: true,
			})

			// POST /api/v1/uploads/{id}/complete
			.post(
				"/uploads/:id/complete",
				({ ctx, params, body }) => files.completeUpload(ctx, { ...body, ...params }),
				{ params: UploadParams, body: CompleteUploadInput, signedIn: true },
			)

			// GET /api/v1/files/{id}
			.get("/files/:id", ({ ctx, params }) => files.getFile(ctx, params), {
				params: UploadParams,
				signedIn: true,
			})

			// GET /api/v1/files/{id}/content
			.get(
				"/files/:id/content",
				async ({ ctx, params, set }) => {
					const { url } = await files.downloadFile(ctx, params);
					set.status = 302;
					set.headers.location = url;
					set.headers["cache-control"] = "no-store";
				},
				{ params: UploadParams, signedIn: true },
			)

			// DELETE /api/v1/files/{id}
			.delete(
				"/files/:id",
				async ({ ctx, params, set }) => {
					await files.deleteFile(ctx, params);
					set.status = 204;
				},
				{ params: UploadParams, signedIn: true },
			)
	);
}
