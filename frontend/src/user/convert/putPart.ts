import { PartError } from "./uploads";

const TIMEOUT_MS = 30 * 60_000;

/** XMLHttpRequest, because fetch still cannot tell how much of a body has been sent. */
export function putPart(
	url: string,
	bytes: Blob,
	onProgress: (sent: number) => void,
	signal: AbortSignal,
): Promise<string> {
	return new Promise((resolve, reject) => {
		const request = new XMLHttpRequest();
		const abort = () => request.abort();
		const settle = (finish: () => void) => {
			signal.removeEventListener("abort", abort);
			finish();
		};
		const fail = (message: string, expired = false) =>
			settle(() => reject(new PartError(message, { expired })));

		request.open("PUT", url);
		request.timeout = TIMEOUT_MS;
		request.upload.onprogress = (event) => onProgress(event.loaded);
		request.onerror = () =>
			fail("The connection was lost. Check your connection and try again.");
		request.ontimeout = () => fail("The upload took too long. Try again.");
		request.onabort = () => settle(() => reject(signal.reason));
		request.onload = () => {
			const etag = request.getResponseHeader("etag");
			if (request.status === 200 && etag) settle(() => resolve(etag));
			else
				fail(
					"The file could not be saved on the server. Try again.",
					request.status === 403,
				);
		};
		signal.addEventListener("abort", abort);
		request.send(bytes);
	});
}
