import { createTransport } from "../transport";

// Run by proxy.test.ts with Bun, because the tests themselves run on Node.
const [proxyUrl = "", ca = "", ...urls] = process.argv.slice(2);
const send = createTransport({ proxyUrl, ca, timeoutMs: 1_000 });
const results: string[] = [];

for (const url of urls) {
	try {
		const { status, body } = await send({ url, headers: { "x-test": "1" }, body: "{}" });
		results.push(`${status} ${body}`.trim());
	} catch (error) {
		const { name, code } = error as NodeJS.ErrnoException;
		results.push(error instanceof Error ? `${error.constructor.name} ${code ?? name}` : "?");
	}
}

process.stdout.write(JSON.stringify(results));
process.exit(0);
