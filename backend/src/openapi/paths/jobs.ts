import { describeOperations } from "../registry";
import { FormatsView, JobView, ListedJobView, NamedJobView, TaskView } from "../schemas";

const SIGNED_OUT = "Signed out, or the key is wrong, revoked, expired or used from elsewhere.";
const NO_JOB = "There is no such job, or you may not see it.";
const tags = ["Jobs"];

export const jobDocs = describeOperations({
	listFormats: {
		summary: "Every conversion on offer, with its options.",
		tags,
		responses: { 200: { description: "The catalogue.", schema: FormatsView } },
	},
	createJob: {
		summary: "Converts uploaded files.",
		description:
			"Send an Idempotency-Key header of your own making. Repeating the request with the same key gives the first job again. Results arrive by webhook, by the events route, or by asking.",
		tags,
		responses: {
			202: { description: "The job, waiting for workers.", schema: JobView },
			400: "A file is missing, or a conversion is not on offer or not allowed.",
			401: SIGNED_OUT,
			503: "The database cannot be reached.",
			403: "You may not convert files in this department.",
			409: "The Idempotency-Key was used for another request.",
			429: "The department has too many files waiting.",
		},
	},
	listJobs: {
		summary: "Jobs, newest first.",
		description: "Pass the last id of a page as cursor to get the next page.",
		tags,
		responses: {
			200: { description: "At most `limit` jobs.", schema: ListedJobView.array() },
			401: SIGNED_OUT,
			503: "The database cannot be reached.",
			403: "You may not see these jobs.",
			400: "The query does not match the schema.",
		},
	},
	getJob: {
		summary: "One job with its counts.",
		tags,
		procedure: "jobs.byId",
		responses: {
			200: { description: "The job.", schema: NamedJobView },
			401: SIGNED_OUT,
			503: "The database cannot be reached.",
			404: NO_JOB,
			400: "The id is not a UUID.",
		},
	},
	listTasks: {
		summary: "The files of a job, with their results.",
		tags,
		responses: {
			200: { description: "At most `limit` tasks.", schema: TaskView.array() },
			401: SIGNED_OUT,
			503: "The database cannot be reached.",
			404: NO_JOB,
			400: "The query does not match the schema.",
		},
	},
	cancelJob: {
		summary: "Stops what has not ended yet.",
		tags,
		responses: {
			200: { description: "The job as it ended.", schema: JobView },
			401: SIGNED_OUT,
			503: "The database cannot be reached.",
			403: "It is somebody else's job.",
			404: NO_JOB,
			409: "The job has already ended.",
			400: "The id is not a UUID.",
		},
	},
	streamJob: {
		summary: "Live progress as server-sent events.",
		description:
			"The stream sends `job` with the job whenever it changes, and the same events as webhooks. It ends with the job, or after ten minutes. Reconnect with Last-Event-ID to miss nothing.",
		tags,
		responses: {
			200: { description: "A text/event-stream." },
			401: SIGNED_OUT,
			503: "The database cannot be reached.",
			404: NO_JOB,
			400: "The id is not a UUID.",
		},
	},
});
