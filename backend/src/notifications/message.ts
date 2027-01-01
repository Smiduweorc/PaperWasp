import { Webhook } from "standardwebhooks";
import type { deliveries, events, webhookEndpoints } from "../db/schema";
import { decrypt } from "../lib/secrets";

export interface Job {
	delivery: typeof deliveries.$inferSelect;
	event: typeof events.$inferSelect;
	endpoint: typeof webhookEndpoints.$inferSelect;
}

export interface OutgoingRequest {
	url: string;
	headers: Record<string, string>;
	body: string;
}

const FILE_NAME_CHARS_MAX = 200;
const HEADLINES: Record<string, string> = {
	"task.completed": "A file was converted",
	"task.failed": "A file could not be converted",
	"job.completed": "A job is done",
	"job.failed": "A job ended with errors",
	"job.cancelled": "A job was cancelled",
	"webhook.test": "This is a test message from PaperWasp",
};

/** In a code span Discord shows links, mentions and formatting as plain text. */
function codeSpan(name: string): string {
	const plain = name.replace(/[`\p{C}]/gu, " ").slice(0, FILE_NAME_CHARS_MAX);

	return `\`${plain}\``;
}

function discordBody({ event, endpoint }: Job, webUrl: string): string {
	const lines = [`${HEADLINES[event.type] ?? event.type}.`];
	const names = event.data.fileNames as { input?: string; result?: string } | undefined;
	const name = names?.input ?? names?.result;

	if (endpoint.includeFileNames && name) lines.push(codeSpan(name));
	if (event.jobId) lines.push(new URL(`/jobs/${event.jobId}`, webUrl).href);

	return JSON.stringify({ content: lines.join("\n"), allowed_mentions: { parse: [] } });
}

function webhookBody({ event, endpoint }: Job): string {
	const { fileNames, ...data } = event.data;

	return JSON.stringify({
		type: event.type,
		timestamp: event.createdAt.toISOString(),
		data: endpoint.includeFileNames && fileNames ? { ...data, fileNames } : data,
	});
}

export function buildRequest(job: Job, webUrl: string, now: Date): OutgoingRequest {
	const { endpoint, event } = job;
	const url = decrypt(endpoint.encryptedUrl, endpoint.id);
	const headers = { "content-type": "application/json", "user-agent": "PaperWasp" };

	if (endpoint.kind === "discord") return { url, headers, body: discordBody(job, webUrl) };
	if (!endpoint.encryptedSecret) throw new Error(`Endpoint ${endpoint.id} has no secret`);

	const body = webhookBody(job);
	const signer = new Webhook(decrypt(endpoint.encryptedSecret, endpoint.id));

	return {
		url,
		headers: {
			...headers,
			"webhook-id": event.id,
			"webhook-timestamp": Math.floor(now.getTime() / 1000).toString(),
			"webhook-signature": signer.sign(event.id, now, body),
		},
		body,
	};
}
