import {
	createCipheriv,
	createDecipheriv,
	createHash,
	createHmac,
	hkdfSync,
	randomBytes,
	randomInt,
	timingSafeEqual,
} from "node:crypto";
import { requireEnv } from "../config/env";

const NONCE_BYTES = 12;
const TAG_BYTES = 16;

// One key per use, so that a value made for one can never be accepted by the other.
const derivedKey = (use: string) => {
	let key: Buffer | undefined;

	return () => {
		key ??= Buffer.from(
			hkdfSync("sha256", Buffer.from(requireEnv("SECRET_KEY"), "base64"), "", use, 32),
		);

		return key;
	};
};
const codeKey = derivedKey("paperwasp/codes");
const encryptionKey = derivedKey("paperwasp/encryption");

/** For values with 128 random bits or more. Anything a person can type needs hashCode. */
export function sha256(value: string): string {
	return createHash("sha256").update(value).digest("hex");
}

export function randomToken(): string {
	return randomBytes(32).toString("base64url");
}

/** `scope` ties the hash to one attempt or one person. */
export function hashCode(scope: string, code: string): string {
	return createHmac("sha256", codeKey()).update(`${scope}\0${code}`).digest("hex");
}

export function hashesMatch(a: string, b: string): boolean {
	const [left, right] = [Buffer.from(a), Buffer.from(b)];

	return left.length === right.length && timingSafeEqual(left, right);
}

export function emailCode(): string {
	return randomInt(100_000_000).toString().padStart(8, "0");
}

/** 80 random bits as four groups of five hex digits. */
export function recoveryCode(): string {
	return (randomBytes(10).toString("hex").match(/.{5}/g) ?? []).join("-");
}

/** AES-256-GCM. `owner` is bound in, so a row copied to another person does not decrypt. */
export function encrypt(plaintext: string, owner: string): string {
	const nonce = randomBytes(NONCE_BYTES);
	const cipher = createCipheriv("aes-256-gcm", encryptionKey(), nonce).setAAD(Buffer.from(owner));
	const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);

	return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString("base64");
}

export function decrypt(encrypted: string, owner: string): string {
	const bytes = Buffer.from(encrypted, "base64");
	const nonce = bytes.subarray(0, NONCE_BYTES);
	const tag = bytes.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES);
	const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), nonce, {
		authTagLength: TAG_BYTES,
	})
		.setAAD(Buffer.from(owner))
		.setAuthTag(tag);

	return Buffer.concat([
		decipher.update(bytes.subarray(NONCE_BYTES + TAG_BYTES)),
		decipher.final(),
	]).toString("utf8");
}
