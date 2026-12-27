import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { base64ToBytes, decodeHeaderJson, deriveMlDsa65Keypair, HEADER_PQ402_RECEIPT, HOSTED_RECEIPT_KEY, receiptKeyFingerprint, signDeliveryReceipt, type SignedDeliveryReceipt } from "../src/index.js";
import { createReceiptGate } from "../src/receipts/gate.js";
import { HOSTED_RECEIPT_PUBLIC_KEY } from "../src/receipts/hosted-key.js";

/** Attacks on the short receipt header that leaves the hosted key out. */
const hosted = decodeHeaderJson<SignedDeliveryReceipt>(readFileSync(new URL("../../mcp/test/hosted-receipt.txt", import.meta.url), "utf8").trim());
const part = (bytes: Uint8Array | string) => Buffer.from(bytes as never).toString("base64url");
const { fields } = hosted;
const base = { origin: "https://shop.test", payTo: fields.payTo, network: fields.network, asset: fields.asset, minAmount: fields.amount, resource: null };
const own = deriveMlDsa65Keypair(new Uint8Array(32).fill(2));
async function ask(value: string, over: object = {}) {
  const result = await createReceiptGate({ ...base, allowBearer: true, ...over })({ method: "GET", target: "/", header: (name) => (name === HEADER_PQ402_RECEIPT ? value : null) });
  if ("access" in result) return "open";
  const { error, reason } = (await result.answer.json()) as { error: string; reason?: string };
  return reason ? `${error} ${reason}` : error;
}
const short = (receipt: SignedDeliveryReceipt, ...more: string[]) => [part(JSON.stringify(receipt.fields)), part(base64ToBytes(receipt.signature)), ...more].join(".");

describe("a receipt without its key", () => {
  it("the built-in key is the published one", () => expect(receiptKeyFingerprint(HOSTED_RECEIPT_PUBLIC_KEY)).toBe(HOSTED_RECEIPT_KEY));
  it("opens only for a real signature by the hosted key, and only where that is trusted", async () => {
    expect(await ask(short(hosted))).toBe("open");
    expect(await ask(short(hosted), { trustedKeys: own.publicKey })).toBe("receipt_not_accepted facilitator_key_mismatch");
    const forged = signDeliveryReceipt(fields, own);
    expect(await ask(short(forged))).toBe("receipt_not_accepted invalid_receipt_signature");
    // Not even where the signer is trusted: it has to be named.
    expect(await ask(short(forged), { trustedKeys: own.publicKey })).toBe("receipt_not_accepted invalid_receipt_signature");
    expect(await ask(short(forged, part(own.publicKey)))).toBe("receipt_not_accepted facilitator_key_mismatch");
    expect(await ask(short({ ...hosted, fields: { ...fields, amount: "999999999" } }))).toBe("receipt_not_accepted invalid_receipt_signature");
  });
  it("refuses empty and extra parts", async () => {
    for (const value of [`${short(hosted)}.`, `${short(hosted)}..`, short(hosted, "", part(own.publicKey)), short(hosted).split(".")[0]! + ".", `.${short(hosted)}`]) expect(await ask(value)).toBe("invalid_receipt");
  });
});
