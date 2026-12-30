/** The vectors in spec/x402-jws: ML-DSA-65 offers and receipts as JWS, a format of x402 and not PQ402's own. */
import { readdirSync } from "node:fs";
import { generateMlDsa44Keypair, deriveMlDsa65Keypair, verifyMlDsa44, verifyMlDsa65 } from "@pq402xyz/sdk";
import { describe, expect, it } from "vitest";
import { buildVectors, decide, hasOpenssl, opensslVerify, run, signatureAlone, type Vector, type VerifyMlDsa65 } from "../spec/x402-jws/generate.js";
import { readVectors } from "./support.js";

const names = readdirSync(new URL("../spec/x402-jws/", import.meta.url)).filter((name) => name.endsWith(".json") && name !== "index.json");
const vectors = names.map((name) => readVectors<Vector>(`../x402-jws/${name}`));
const find = (name: string) => vectors.find((v) => v.name === name)!;
const implementations: Array<[string, VerifyMlDsa65]> = [["the SDK", verifyMlDsa65], ...(hasOpenssl ? [["node:crypto", opensslVerify] as [string, VerifyMlDsa65]] : [])];

/** The three parts of the JWS, decoded, and the bytes that are signed. */
function open(v: Vector) {
  const [header, payload, signature] = (v.receipt ?? v.offer)!.signature.split(".") as [string, string, string];
  return { signed: Buffer.from(`${header}.${payload}`), signature: new Uint8Array(Buffer.from(signature, "base64url")) };
}

it("holds the expected number of cases", () => {
  const count = (kind: string, layer: string | null) => vectors.filter((v) => v.kind === kind && v.expected.layer === layer).length;
  expect(vectors).toHaveLength(29);
  expect(count("positive", null)).toBe(4);
  expect(count("negative", "signature")).toBe(9);
  expect(count("negative", "key-or-header")).toBe(6);
  expect(count("negative", "application")).toBe(8);
  expect(count("accepted-edge-case", null)).toBe(2);
});

it("matches what the script makes, byte for byte", () => {
  expect(run({ check: true, log: () => {} })).toEqual([]);
  expect(names.sort()).toEqual(buildVectors().map((v) => `${v.name}.json`).sort());
});

/** Older releases of Node.js 22 come with an OpenSSL without ML-DSA. The Rust test is a second implementation there. */
it("runs node:crypto too where Node.js has ML-DSA", () => {
  if (Number(process.versions.node.split(".")[0]) >= 24) expect(hasOpenssl).toBe(true);
});

describe.each(implementations)("with %s", (_, verify) => {
  it.each(vectors)("$name: $expected.verdict", (v) => {
    expect(signatureAlone(v, verify)).toBe(v.expected.signatureValid);
    const { verdict, layer, reason } = v.expected;
    expect(decide(v, verify)).toEqual({ verdict, layer, reason });
  });
});

/** So a case can't pass because something else in it is broken. */
describe("each signature case fails for its own reason", () => {
  const seed = (first: number) => Uint8Array.from({ length: 32 }, (_, i) => first + i);
  const key = deriveMlDsa65Keypair(seed(0)).publicKey;

  it("the ML-DSA-44 signature is genuine", () => {
    const { signed, signature } = open(find("ml-dsa-44-signature-labeled-65"));
    expect(verifyMlDsa44(signature, signed, generateMlDsa44Keypair(seed(0)).publicKey)).toBe(true);
  });

  it("the signature with a context is genuine under that context", () => {
    const { signed, signature } = open(find("context-not-empty"));
    expect(verifyMlDsa65(signature, signed, key, { context: new TextEncoder().encode("x402-receipt") })).toBe(true);
  });

  it("the reordered payload holds the same fields as the signed one", () => {
    const payload = (name: string) => JSON.parse(find(name).decoded.payload) as object;
    expect(payload("payload-reordered-after-signing")).toEqual(payload("receipt-valid"));
    expect(find("payload-reordered-after-signing").decoded.payload).not.toBe(find("receipt-valid").decoded.payload);
  });

  it.each([["signature-too-short", 3308], ["signature-too-long", 3310], ["signature-empty", 0], ["ml-dsa-44-signature-labeled-65", 2420]])("%s has %i bytes", (name, length) => {
    expect(open(find(name)).signature).toHaveLength(length);
  });
});
