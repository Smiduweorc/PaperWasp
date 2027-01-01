import { CompleteUploadInput, CreateUploadInput, UploadParams } from "../../models/files";
import { REST_PREFIX } from "../../rest/prefix";
import { describeRoutes } from "../registry";
import { FileView, UploadView } from "../schemas";

const SIGNED_OUT = "Signed out, or the key is wrong, revoked, expired or used from elsewhere.";
const NO_FILE = "There is no such file, or it is not yours.";
const tags = ["Files"];
const access = "signedIn";

describeRoutes([
	{
		method: "post",
		path: `${REST_PREFIX}/uploads`,
		operationId: "createUpload",
		summary: "Starts an upload and returns one signed URL per part.",
		description:
			"PUT each part to its URL with exactly the given number of bytes, keep the ETag header of each answer, then call the complete route. The URLs work for one hour.",
		tags,
		access,
		procedure: "files.createUpload",
		request: { body: CreateUploadInput },
		responses: {
			201: { description: "The URLs to send the parts to.", schema: UploadView },
			400: "Too large, or a type that cannot be converted.",
			401: SIGNED_OUT,
			503: "The database cannot be reached.",
			403: "You may not convert files in this department.",
		},
	},
	{
		method: "get",
		path: `${REST_PREFIX}/uploads/:id/parts`,
		operationId: "resumeUpload",
		summary: "New URLs for the parts that are still missing.",
		tags,
		access,
		procedure: "files.resumeUpload",
		request: { params: UploadParams },
		responses: {
			200: { description: "The missing parts.", schema: UploadView },
			401: SIGNED_OUT,
			503: "The database cannot be reached.",
			404: NO_FILE,
			409: "The upload is already complete.",
			400: "The id is not a UUID.",
		},
	},
	{
		method: "post",
		path: `${REST_PREFIX}/uploads/:id/complete`,
		operationId: "completeUpload",
		summary: "Joins the parts and checks size and content.",
		description: "Safe to repeat.",
		tags,
		access,
		request: { params: UploadParams, body: CompleteUploadInput },
		responses: {
			200: { description: "The file, ready for a job.", schema: FileView },
			400: "Parts are missing, or the content is not what the name says.",
			401: SIGNED_OUT,
			503: "The database cannot be reached.",
			404: NO_FILE,
		},
	},
	{
		method: "get",
		path: `${REST_PREFIX}/files/:id`,
		operationId: "getFile",
		summary: "Details of one of your files.",
		tags,
		access,
		request: { params: UploadParams },
		responses: {
			200: { description: "The file.", schema: FileView },
			401: SIGNED_OUT,
			503: "The database cannot be reached.",
			404: NO_FILE,
			400: "The id is not a UUID.",
		},
	},
	{
		method: "get",
		path: `${REST_PREFIX}/files/:id/content`,
		operationId: "downloadFile",
		summary: "Sends you on to the file's bytes.",
		description:
			"Follow the redirect within 60 seconds and do not send your credentials there. The storage answers Range requests, so large files can be read in pieces.",
		tags,
		access,
		request: { params: UploadParams },
		responses: {
			302: { description: "The signed URL is in the Location header." },
			401: SIGNED_OUT,
			503: "The database cannot be reached.",
			404: NO_FILE,
			400: "The id is not a UUID.",
		},
	},
	{
		method: "delete",
		path: `${REST_PREFIX}/files/:id`,
		operationId: "deleteFile",
		summary: "Deletes a file now.",
		tags,
		access,
		procedure: "files.delete",
		request: { params: UploadParams },
		responses: {
			204: { description: "Deleted." },
			401: SIGNED_OUT,
			503: "The database cannot be reached.",
			404: NO_FILE,
			409: "A job still needs the file.",
			400: "The id is not a UUID.",
		},
	},
]);
