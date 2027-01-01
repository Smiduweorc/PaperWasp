import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonical, localSigner, parseSealedFile, readPublicKeys, sealHash } from "../seal";

describe("canonical JSON", () => {
	it.each([
		[{ b: 1, a: [true, null, "x"] }, '{"a":[true,null,"x"],"b":1}'],
		[{ 10: "a", 9: "b" }, '{"10":"a","9":"b"}'],
		[{ a: { d: 1, c: { f: 1, e: 2 } } }, '{"a":{"c":{"e":2,"f":1},"d":1}}'],
		[{ a: 'say "\n"' }, '{"a":"say \\"\\n\\""}'],
		[{}, "{}"],
	])("writes %o one way only", (value, text) => {
		expect(canonical(value)).toBe(text);
	});
});

it("hashes the hash before it with the content", () => {
	// printf 'abc\n{}\n' | sha256sum
	expect(sealHash("abc", "{}\n")).toBe(
		"56b3b2a787142283735a52d680ceefac8184db000d4e44c6b97e967306dc3c0e",
	);
});

it("reads a key as PEM or base64, and names it by its public half", () => {
	const { privateKey, publicKey } = generateKeyPairSync("ed25519");
	const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
	const base64 = privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");
	const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();

	expect(localSigner(pem).keyId).toBe(localSigner(base64).keyId);
	expect([...readPublicKeys([publicPem]).keys()]).toEqual([localSigner(pem).keyId]);
});

it("refuses a key of another kind", () => {
	const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
	const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

	expect(() => localSigner(pem)).toThrow("Not an Ed25519 key");
});

it.each(["", "\n", "{}\n", "{}\n{}\n", "null\nnull\n", "no json"])("cannot read %o", (text) => {
	expect(parseSealedFile(text)).toBeUndefined();
});
