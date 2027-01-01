import {
	createHash,
	createPrivateKey,
	createPublicKey,
	type KeyObject,
	sign,
	verify,
} from "node:crypto";

/**
 * The format of a sealed batch, without database, storage or settings, so that the
 * offline check needs nothing but the files and the public key.
 *
 * One batch is one JSON Lines file: a header, one line per event, and the seal.
 */

/** What the first seal names as the one before it. */
export const NO_PREVIOUS_HASH = "0".repeat(64);
/** Signed with the hash, so that no other use of the key could produce a valid seal. */
const SIGNED_PREFIX = "paperwasp audit seal v1\n";

export interface SealHeader {
	number: number;
	/** Transaction numbers, as text because they can exceed 2^53. */
	fromXid: string;
	/** Not included. */
	toXid: string;
	eventCount: number;
	previousHash: string;
}

export interface Seal {
	hash: string;
	signature: string;
	keyId: string;
}

/** Holds the private key, or reaches the service that does. */
export interface Signer {
	keyId: string;
	/** Ed25519, in base64. */
	sign(message: Uint8Array): Promise<string>;
}

export type PublicKeys = ReadonlyMap<string, KeyObject>;

/** JSON with sorted keys and no spaces, as in RFC 8785. Fields that are undefined are left out. */
export function canonical(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
	if (value === null || typeof value !== "object") return JSON.stringify(value);

	const fields = Object.entries(value)
		.filter(([, field]) => field !== undefined)
		.sort(([a], [b]) => (a < b ? -1 : 1))
		.map(([key, field]) => `${JSON.stringify(key)}:${canonical(field)}`);

	return `{${fields.join(",")}}`;
}

export function sealContent(header: SealHeader, eventLines: readonly string[]): string {
	return [canonical(header), ...eventLines].map((line) => `${line}\n`).join("");
}

export function sealHash(previousHash: string, content: string): string {
	return createHash("sha256").update(previousHash).update("\n").update(content).digest("hex");
}

const signedMessage = (hash: string) => Buffer.from(SIGNED_PREFIX + hash);

export async function makeSeal(
	signer: Signer,
	previousHash: string,
	content: string,
): Promise<Seal> {
	const hash = sealHash(previousHash, content);

	return { hash, signature: await signer.sign(signedMessage(hash)), keyId: signer.keyId };
}

export function hasValidSignature(keys: PublicKeys, seal: Seal): boolean {
	const key = keys.get(seal.keyId);

	return (
		key !== undefined &&
		verify(null, signedMessage(seal.hash), key, Buffer.from(seal.signature, "base64"))
	);
}

export const sealedFile = (content: string, { hash, signature, keyId }: Seal): string =>
	`${content}${canonical({ seal: { hash, signature, keyId } })}\n`;

/** Undefined when the text is not a sealed batch. */
export function parseSealedFile(
	text: string,
): { header: SealHeader; content: string; seal: Seal } | undefined {
	const end = text.lastIndexOf("\n", text.length - 2) + 1;
	const content = text.slice(0, end);

	try {
		const header = JSON.parse(content.slice(0, content.indexOf("\n"))) as SealHeader;
		const { seal } = JSON.parse(text.slice(end)) as { seal: Seal };
		const isSeal =
			Number.isSafeInteger(header.number) &&
			[header.fromXid, header.toXid, header.previousHash].every(isText) &&
			[seal.hash, seal.signature, seal.keyId].every(isText);

		return isSeal ? { header, content, seal } : undefined;
	} catch {
		return undefined;
	}
}

const isText = (value: unknown) => typeof value === "string";

/** Zero-padded, so that the archive lists its files in order. */
export const sealName = (number: number): string => `${String(number).padStart(12, "0")}.jsonl`;

function keyBytes(key: string): { pem: string } | { der: Buffer } {
	return key.includes("-----BEGIN") ? { pem: key } : { der: Buffer.from(key, "base64") };
}

function keyIdOf(key: KeyObject): string {
	if (key.asymmetricKeyType !== "ed25519") throw new Error("Not an Ed25519 key");

	return createHash("sha256")
		.update(key.export({ type: "spki", format: "der" }))
		.digest("hex");
}

/** PKCS8, as PEM or as the same bytes in base64. */
export function localSigner(privateKey: string): Signer & { publicKey: string } {
	const bytes = keyBytes(privateKey);
	const key =
		"pem" in bytes
			? createPrivateKey(bytes.pem)
			: createPrivateKey({ key: bytes.der, format: "der", type: "pkcs8" });
	const publicKey = createPublicKey(key);

	return {
		keyId: keyIdOf(publicKey),
		publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
		sign: async (message) => sign(null, message, key).toString("base64"),
	};
}

/** SPKI, as PEM or in base64. Several, because old seals keep the key they were made with. */
export function readPublicKeys(publicKeys: readonly string[]): PublicKeys {
	return new Map(
		publicKeys.map((text) => {
			const bytes = keyBytes(text);
			const key =
				"pem" in bytes
					? createPublicKey(bytes.pem)
					: createPublicKey({ key: bytes.der, format: "der", type: "spki" });

			return [keyIdOf(key), key];
		}),
	);
}
