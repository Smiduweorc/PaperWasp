/**
 * bun scripts/notices.ts
 *
 * Writes the licence texts of the code that is built into our own files: the web apps
 * (THIRD_PARTY_NOTICES) and the worker (worker/THIRD_PARTY_NOTICES). Needs Go and the internet.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

interface Notice {
	name: string;
	text: string;
}

const ROOT = join(import.meta.dirname, "..");
const LICENCE_FILE = /^(licen[sc]e|copying|notice)/i;

function textsIn(folder: string, name: string): string {
	const files = readdirSync(folder)
		.filter((file) => LICENCE_FILE.test(file))
		.sort();

	if (files.length === 0) throw new Error(`${name} has no licence file.`);

	return files.map((file) => readFileSync(join(folder, file), "utf8").trim()).join("\n\n");
}

function folderOf(name: string, from: string): string {
	const folder = join(from, "node_modules", name);

	if (existsSync(join(folder, "package.json"))) return realpathSync(folder);
	if (from === dirname(from)) throw new Error(`${name} is not installed.`);

	return folderOf(name, dirname(from));
}

/** The dependencies of a package and theirs. Development tools are not built in. */
function packagesOf(folder: string, found = new Map<string, Notice>()): Map<string, Notice> {
	const { dependencies = {} } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));

	for (const name of Object.keys(dependencies)) {
		if (name.startsWith("@paperwasp/")) continue;

		const place = folderOf(name, folder);
		const { version } = JSON.parse(readFileSync(join(place, "package.json"), "utf8"));
		const key = `${name} ${version}`;
		if (found.has(key)) continue;

		found.set(key, { name: key, text: textsIn(place, key) });
		packagesOf(place, found);
	}

	return found;
}

function goModules(): Notice[] {
	const format = "{{with .Module}}{{if not .Main}}{{.Path}} {{.Version}}\t{{.Dir}}{{end}}{{end}}";
	const lines = execFileSync("go", ["list", "-deps", "-f", format, "."], {
		cwd: join(ROOT, "worker"),
		encoding: "utf8",
	}).split("\n");

	return [...new Set(lines)].filter(Boolean).map((line) => {
		const [name = "", folder = ""] = line.split("\t");

		return { name, text: textsIn(folder, name) };
	});
}

/** For code that is not installed here with its licence. */
async function fromGitHub(name: string, repository: string, tag: string): Promise<Notice> {
	const url = `https://raw.githubusercontent.com/${repository}/${tag}/LICENSE`;
	const answer = await fetch(url);

	if (!answer.ok) throw new Error(`${url} answers ${answer.status}.`);

	return { name, text: (await answer.text()).trim() };
}

/** Packages with the same text share one entry. */
function write(path: string, intro: string, notices: Iterable<Notice>): void {
	const byText = new Map<string, string[]>();

	for (const { name, text } of notices) {
		const clean = text.replace(/\r/g, "").replace(/[ \t]+$/gm, "");
		byText.set(clean, [...(byText.get(clean) ?? []), name]);
	}

	const line = "-".repeat(80);
	const entries = [...byText].map(([text, names]) => `${line}\n${names.join("\n")}\n\n${text}\n`);

	writeFileSync(join(ROOT, path), `${intro}\n\n${entries.join("\n")}`);
}

write(
	"THIRD_PARTY_NOTICES",
	'The web apps of PaperWasp contain the packages below. docs/operations.md, "Licences", lists\nthe programs in the container images.',
	packagesOf(join(ROOT, "frontend")).values(),
);
const yara = /yara-x\/releases\/download\/(v[\d.]+)/.exec(
	readFileSync(join(ROOT, "worker/Dockerfile"), "utf8"),
)?.[1];

if (!yara) throw new Error("worker/Dockerfile names no version of YARA-X.");

write("worker/THIRD_PARTY_NOTICES", "The worker of PaperWasp contains the code below.", [
	...goModules(),
	await fromGitHub("Go standard library", "golang/go", "master"),
	await fromGitHub(`YARA-X ${yara}`, "VirusTotal/yara-x", yara),
]);
