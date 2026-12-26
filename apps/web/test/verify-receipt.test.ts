import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  base64ToBytes, bytesToBase64, canonicalJson, decodeHeaderJson, deriveMlDsa65Keypair, HOSTED_RECEIPT_KEY, receiptKeyFingerprint, signDeliveryReceipt,
  type DeliveryReceiptFields, type SignedDeliveryReceipt,
} from "@pq402xyz/sdk";
import { PQ402_RECEIPT_KEY } from "@/lib/receipt-key";
import { decodeReceipt, encodeReceipt, MAX_INPUT_CHARS, MAX_LINK_CHARS, parseReceipt, readVerifyLink, receiptPath, transactionPath } from "@/lib/receipt-link";
import { SAMPLE_RECEIPT, verifyInput, verifyReceipt } from "@/lib/verify-proof";

const key = deriveMlDsa65Keypair(new Uint8Array(32).fill(7));
const ourKey = bytesToBase64(key.publicKey);
const sign = (over: Partial<DeliveryReceiptFields> = {}) => signDeliveryReceipt({ ...SAMPLE_RECEIPT.fields, ...over }, key);
const copy = (): SignedDeliveryReceipt => structuredClone(SAMPLE_RECEIPT);
const flip = (text: string) => { const bytes = base64ToBytes(text); bytes[100]! ^= 1; return bytesToBase64(bytes); };

// Every receipt test runs with the network cut off.
const blocked = vi.fn(() => { throw new Error("a receipt check used the network"); });
beforeEach(() => { blocked.mockClear(); vi.stubGlobal("fetch", blocked); vi.stubGlobal("XMLHttpRequest", blocked); vi.stubGlobal("WebSocket", blocked); });
afterEach(() => { expect(blocked).not.toHaveBeenCalled(); vi.unstubAllGlobals(); });

describe("offline receipt check", () => {
  it("bundles the key PQ402 publishes and a real hosted receipt", () => {
    expect(receiptKeyFingerprint(PQ402_RECEIPT_KEY)).toBe(HOSTED_RECEIPT_KEY);
    const hosted = readFileSync(new URL("../../../packages/mcp/test/hosted-receipt.txt", import.meta.url), "utf8").trim();
    expect(SAMPLE_RECEIPT).toEqual(decodeHeaderJson(hosted));
  });
  it("passes the sample, and shows what was signed", async () => {
    const proof = await verifyInput(JSON.stringify(SAMPLE_RECEIPT));
    if (proof.kind !== "receipt") throw new Error("expected a receipt");
    expect(proof).toMatchObject({ ok: true, status: "genuine", network: { id: "edgenet", label: "Solana Edgenet" }, hash: SAMPLE_RECEIPT.hash });
    expect(proof.payload).toBe(canonicalJson(SAMPLE_RECEIPT.fields));
    expect(proof.checks.map((c) => c.state)).toEqual(["pass", "pass", "pass"]);
  });
  it.each(Object.keys(SAMPLE_RECEIPT.fields) as (keyof DeliveryReceiptFields)[])("fails when %s is changed", (field) => {
    const receipt = copy();
    Object.assign(receipt.fields, { [field]: `${String(receipt.fields[field])}1` });
    expect(verifyReceipt(receipt)).toMatchObject({ ok: false, status: "invalid", checks: [{ label: "Signature", state: "fail" }] });
  });
  it("fails when a field is added", () => {
    const receipt = copy();
    receipt.fields.authorizationHash = "00";
    expect(verifyReceipt(receipt).status).toBe("invalid");
  });
  it("fails a changed signature, key or hash", () => {
    expect(verifyReceipt({ ...copy(), signature: flip(SAMPLE_RECEIPT.signature) }).status).toBe("invalid");
    expect(verifyReceipt({ ...copy(), publicKey: flip(SAMPLE_RECEIPT.publicKey) }).status).toBe("invalid");
    expect(verifyReceipt({ ...copy(), signature: "", publicKey: "" }).status).toBe("invalid");
    const hash = verifyReceipt({ ...copy(), hash: "0".repeat(64) });
    expect(hash).toMatchObject({ ok: false, status: "invalid", hash: SAMPLE_RECEIPT.hash });
    expect(hash.checks.map((c) => [c.label, c.state])).toEqual([["Signature", "pass"], ["Receipt hash", "fail"]]);
  });
  it("keeps a valid signature from another key apart from a genuine one", () => {
    const proof = verifyReceipt(sign());
    expect(proof).toMatchObject({ ok: false, status: "foreign" });
    expect(proof.checks.map((c) => c.state)).toEqual(["pass", "pass", "fail"]);
  });
  it("names the network of Bridge, simulated and unknown receipts", () => {
    const bridge = verifyReceipt(sign({ mode: "solana-mainnet-bridge", network: "solana-mainnet-bridge", asset: "USDC", authorizationHash: "ab".repeat(32) }), ourKey);
    expect(bridge).toMatchObject({ ok: true, status: "genuine", network: { id: "bridge", label: "Mainnet Bridge" } });
    expect(bridge.payload).toContain("authorizationHash");
    expect(verifyReceipt(sign({ mode: "local-sim", network: "local-sim" })).network.id).toBe("local");
    expect(verifyReceipt(sign({ network: "elsewhere" })).network).toMatchObject({ id: "unknown" });
  });
});

describe("receipt links", () => {
  const read = (path: string) => { const url = new URL(path, "https://pq402.com"); return readVerifyLink(url.search, url.hash); };

  it("round-trips, including text outside ASCII", () => {
    for (const receipt of [SAMPLE_RECEIPT, sign({ resource: "https://example.com/données/東京?q=🔐" })]) {
      const path = receiptPath(receipt);
      expect(path).toMatch(/^\/verify\?receipt=[A-Za-z0-9_-]+$/);
      expect(path.length).toBeLessThan(14_000);
      const link = read(path)!;
      expect(link.kind).toBe("receipt");
      expect(decodeReceipt(link.value)).toEqual(receipt);
      expect(verifyReceipt(decodeReceipt(link.value), receipt.publicKey).status).toBe("genuine");
    }
  });
  it("carries only the receipt", () => {
    expect(decodeReceipt(encodeReceipt({ ...copy(), note: "extra" } as SignedDeliveryReceipt))).toEqual(SAMPLE_RECEIPT);
  });
  it("reads the query before the hash, and plain base64", () => {
    const encoded = encodeReceipt(SAMPLE_RECEIPT);
    expect(read(`/verify#receipt=${encoded}`)).toEqual({ kind: "receipt", value: encoded });
    expect(read(`/verify?receipt=a#receipt=b`)).toEqual({ kind: "receipt", value: "a" });
    expect(read("/verify?receipt=a+b/c=")).toEqual({ kind: "receipt", value: "a+b/c=" });
    expect(read("/verify")).toBeNull();
    expect(read("/verify#top")).toBeNull();
  });
  it("links to a transaction", () => {
    expect(transactionPath("A".repeat(64))).toBe(`/verify?tx=${"a".repeat(64)}`);
    expect(read(transactionPath("a".repeat(64)))).toEqual({ kind: "transaction", value: "a".repeat(64) });
    for (const bad of ["", "abc", "g".repeat(64), "a".repeat(65)]) expect(() => transactionPath(bad)).toThrow(/64 hex/);
  });
  it("refuses damaged values with a plain explanation", () => {
    const encoded = encodeReceipt(SAMPLE_RECEIPT);
    for (const bad of ["", "%%%", "a", encoded.slice(0, 5000), "_w"]) expect(() => decodeReceipt(bad)).toThrow(/can’t be read/);
    for (const bad of [null, [], {}, { fields: {} }]) expect(() => decodeReceipt(btoa(JSON.stringify(bad)))).toThrow(/not a PQ402 receipt/);
    for (const amount of [1000, null, { a: 1 }]) expect(() => parseReceipt(JSON.stringify({ ...copy(), fields: { ...SAMPLE_RECEIPT.fields, amount } }))).toThrow(/amount/);
  });
  it("refuses oversized values", () => {
    expect(() => decodeReceipt("a".repeat(MAX_LINK_CHARS + 1))).toThrow(/too large/);
    expect(() => parseReceipt("a".repeat(MAX_INPUT_CHARS + 1))).toThrow(/too large/);
    expect(() => receiptPath(sign({ resource: `https://example.com/${"a".repeat(6000)}` }))).toThrow(/too long/);
  });
});
