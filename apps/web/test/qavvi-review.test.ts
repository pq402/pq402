import { resolve } from "node:path";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bytesToBase64, deriveMlDsa65Keypair, NETWORK_MAINNET_BRIDGE, qavviReviewDigest, signBridgeAuthorization, signDeliveryReceipt } from "@pq402xyz/sdk";
import * as samples from "@/content/qavvi-option";
import { checkReview, SAMPLE_RECEIPT, verifyReceipt } from "@/lib/verify-proof";

const key = deriveMlDsa65Keypair(new Uint8Array(32).fill(7));
const terms = { payTo: "seller", amount: "5", asset: "SOL", resource: "https://shop.test/", nonce: "bm9uY2U=", expiresAt: "2030-01-01T00:00:00.000Z" };
const evidence = { version: "v1", challenge: signBridgeAuthorization(terms, key).hash };
const qavviCapsuleReview = qavviReviewDigest(evidence);
const authorization = signBridgeAuthorization({ ...terms, qavviCapsuleReview }, key);
const sign = (over = {}) => signDeliveryReceipt({ ...SAMPLE_RECEIPT.fields, mode: NETWORK_MAINNET_BRIDGE, network: NETWORK_MAINNET_BRIDGE, authorizationHash: authorization.hash, qavviCapsuleReview, ...over }, key);

const blocked = vi.fn(() => { throw new Error("a review check used the network"); });
beforeEach(() => { vi.stubGlobal("fetch", blocked); });
afterEach(() => { expect(blocked).not.toHaveBeenCalled(); vi.unstubAllGlobals(); });

describe("the review digest on /verify", () => {
  it("is shown only if a valid receipt names one", () => {
    expect(verifyReceipt(sign(), bytesToBase64(key.publicKey))).toMatchObject({ status: "genuine", review: qavviCapsuleReview });
    expect(verifyReceipt(SAMPLE_RECEIPT)).not.toHaveProperty("review");
    for (const bad of ["AB", {}, 5, null]) expect(verifyReceipt(sign({ qavviCapsuleReview: bad }))).not.toHaveProperty("review");
    const tampered = sign();
    tampered.fields.qavviCapsuleReview = "0".repeat(64);
    expect(verifyReceipt(tampered)).toMatchObject({ status: "invalid" });
    expect(verifyReceipt(tampered)).not.toHaveProperty("review");
  });
  it("is compared with pasted evidence, and with the authorization if there is one", () => {
    expect(checkReview(sign(), JSON.stringify(evidence)).map((c) => [c.label, c.state])).toEqual([["Review evidence", "pass"]]);
    expect(checkReview(sign(), JSON.stringify({ evidence, authorization }, null, 2)).map((c) => c.state)).toEqual(["pass", "pass"]);
    expect(checkReview(sign(), JSON.stringify({ ...evidence, version: "v2" }))).toMatchObject([{ state: "fail", detail: expect.stringContaining("another digest") }]);
    expect(checkReview(sign({ authorizationHash: "00" }), JSON.stringify({ evidence, authorization }))).toMatchObject([{ state: "fail", detail: expect.stringContaining("not the one") }]);
    expect(checkReview(sign(), JSON.stringify({ evidence, authorization: { fields: null } }))).toMatchObject([{ state: "fail" }]);
    for (const bad of ["5", "null", "[]", '"text"']) expect(checkReview(sign(), bad)).toMatchObject([{ state: "fail" }]);
    const { hash, fields } = signBridgeAuthorization({ ...terms, transactionDigest: "12".repeat(32) }, key);
    const bound = { version: "v1", challenge: hash };
    const names = { transactionDigest: fields.transactionDigest!, qavviCapsuleReview: qavviReviewDigest(bound) };
    const saved = signBridgeAuthorization({ ...terms, ...names }, key);
    const pasted = JSON.stringify({ evidence: bound, authorization: saved });
    expect(checkReview(sign({ ...names, authorizationHash: saved.hash }), pasted).map((c) => [c.label, c.state])).toEqual([["Review evidence", "pass"], ["Review challenge", "pass"], ["Transaction digest", "pass"]]);
    expect(checkReview(sign({ ...names, transactionDigest: "34".repeat(32), authorizationHash: saved.hash }), pasted)).toMatchObject([{ state: "fail", detail: expect.stringContaining("different transactions") }]);
    for (const [bad, message] of [["", /first/], ["{", /not JSON/], ["1".repeat(1_000_001), /too large/]] as const) expect(() => checkReview(sign(), bad)).toThrow(message);
  });
});

it("both code samples type-check", () => {
  const dir = resolve(import.meta.dirname, "../src/content");
  const files = new Map(Object.entries(samples).map(([name, text]) => [resolve(dir, `__${name}.ts`), text]));
  expect(files.size).toBe(2);
  const options: ts.CompilerOptions = { strict: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"], types: ["node"] };
  const host = ts.createCompilerHost(options);
  const { fileExists, readFile } = host;
  host.fileExists = (f) => files.has(f) || fileExists(f);
  host.readFile = (f) => files.get(f) ?? readFile(f);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (f, v, ...rest) => { const text = files.get(f); return text === undefined ? getSourceFile(f, v, ...rest) : ts.createSourceFile(f, text, v); };
  const problems = ts.getPreEmitDiagnostics(ts.createProgram([...files.keys()], options, host));
  expect(problems.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))).toEqual([]);
});
