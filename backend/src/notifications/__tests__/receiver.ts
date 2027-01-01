import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { IncomingHttpHeaders, ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface Received {
	path: string;
	headers: IncomingHttpHeaders;
	body: string;
}

/** An HTTPS server that keeps what it gets and answers as told. */
export interface Receiver {
	ca: string;
	port: number;
	received: Received[];
	answer: (response: ServerResponse) => void;
	close(): void;
}

/** Made for each run, so that no private key is in the repository. */
function makeCertificate(): { key: string; cert: string } {
	const folder = mkdtempSync(join(tmpdir(), "paperwasp-"));
	const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];

	try {
		const names = "subjectAltName=DNS:hook.test,DNS:localhost,IP:127.0.0.1";
		execFileSync(
			"openssl",
			[
				...["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256"],
				...["-nodes", "-days", "2", "-subj", "/CN=hook.test", "-addext", names],
				...["-keyout", key, "-out", cert],
			],
			{ stdio: "ignore" },
		);

		return { key: readFileSync(key, "utf8"), cert: readFileSync(cert, "utf8") };
	} finally {
		rmSync(folder, { recursive: true });
	}
}

export const respond =
	(status: number, body = "", headers: Record<string, string> = {}) =>
	(response: ServerResponse) =>
		void response.writeHead(status, headers).end(body);

export async function startReceiver(): Promise<Receiver> {
	const { key, cert } = makeCertificate();
	const received: Received[] = [];
	const server: Server = createServer({ key, cert }, async (request, response) => {
		let body = "";
		for await (const chunk of request) body += chunk;
		received.push({ path: request.url ?? "", headers: request.headers, body });
		receiver.answer(response);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const receiver: Receiver = {
		ca: cert,
		port: (server.address() as AddressInfo).port,
		received,
		answer: respond(200),
		close: () => {
			server.close();
			server.closeAllConnections();
		},
	};

	return receiver;
}
