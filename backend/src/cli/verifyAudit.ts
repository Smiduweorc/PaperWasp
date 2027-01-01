import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { readPublicKeys } from "../audit/seal";
import { verifyFiles } from "../audit/verify";

/**
 * bun run verify-audit --archive ./downloaded --public-key ./audit.pub
 *
 * Checks a copy of the archive without the server. Give --public-key again for each key
 * that was used. Imports no settings, so it runs on a machine that has none.
 */
const { values } = parseArgs({
	options: {
		archive: { type: "string" },
		"public-key": { type: "string", multiple: true },
	},
});
const directory = values.archive;

if (!directory || !values["public-key"]) {
	process.stderr.write("Usage: verify-audit --archive <folder> --public-key <file>\n");
	process.exit(2);
}

const keys = readPublicKeys(
	await Promise.all(
		values["public-key"].map(async (file) => (await readFile(file, "utf-8")).trim()),
	),
);
const names = (await readdir(directory)).filter((name) => name.endsWith(".jsonl")).sort();

async function* files(folder: string) {
	for (const name of names) yield { name, text: await readFile(join(folder, name), "utf-8") };
}

const result = await verifyFiles(files(directory), keys);

if (!result.ok) {
	process.stdout.write(`Seal ${result.number} does not match: ${result.problem}\n`);
	process.exit(1);
}
if (result.checked === 0) {
	process.stdout.write("The folder holds no seals.\n");
	process.exit(1);
}

const first = result.lastNumber - result.checked + 1;
process.stdout.write(`Seals ${first} to ${result.lastNumber} match.\n`);
