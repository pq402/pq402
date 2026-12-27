import { describe, expect, it } from "vitest";
import {
  bytesToBase64, createUnlockKey, deriveMlDsa44Keypair, deriveMlDsa65Keypair, encryptPaidResponse, fulfillmentCommitment, fulfillmentKeyHash, isCheckoutOrder, isFulfillmentUrl, NETWORK_EDGENET_PQ, orderDigest, canonicalJson, signDeliveryReceipt,
  signFulfillmentClaim, unlockFulfillment, unlockKeyPair, verifyFulfillmentClaim, type CheckoutOrder, type FulfillmentDocument, type UnlockKey,
} from "../src/index.js";

const receiptKey = deriveMlDsa65Keypair(new Uint8Array(32).fill(1));
const payer = deriveMlDsa44Keypair(new Uint8Array(32).fill(2)), stranger = deriveMlDsa44Keypair(new Uint8Array(32).fill(3));
const base: CheckoutOrder = {
  v: 1, checkoutId: "pl_1", mode: "product", merchantName: "Shop", title: "Files", invoiceNumber: null, lineItems: [{ description: "Files", quantity: 1, unitAmount: "5" }], subtotal: "5", discount: "0", total: "5",
  network: NETWORK_EDGENET_PQ, asset: "SOL", payTo: "11111111111111111111111111111112", splits: null, customerCommitment: null, creditSessionId: null,
};
const secret: FulfillmentDocument = { v: 1, kind: "url", label: "Files", value: "https://example.com/a", salt: "ab".repeat(32) };

async function purchase(document: unknown = secret, commitment = fulfillmentCommitment(document as FulfillmentDocument)) {
  const unlockKey = createUnlockKey("pl_1");
  const order: CheckoutOrder = { ...base, fulfillmentKey: unlockKey.fulfillmentKey, fulfillmentCommitment: commitment };
  const receipt = signDeliveryReceipt({
    mode: NETWORK_EDGENET_PQ, network: NETWORK_EDGENET_PQ, transaction: "t", payer: "p", payTo: base.payTo, amount: "5", asset: "SOL", resource: "https://pq402.com/api/v1/pay/pl_1", settledAt: "2026-12-26T00:00:00.000Z", order: orderDigest(order),
  }, receiptKey);
  const envelope = await encryptPaidResponse({ publicKey: unlockKeyPair(unlockKey).publicKey, receiptId: receipt.hash, body: canonicalJson(document) });
  return { order, receipt, envelope, unlockKey };
}
const open = (input: Awaited<ReturnType<typeof purchase>>, key = receiptKey.publicKey) => unlockFulfillment(input, key);

describe("orders with instant access", () => {
  it("name both hashes or neither", () => {
    const hash = "0".repeat(64);
    expect(isCheckoutOrder(base)).toBe(true);
    expect(isCheckoutOrder({ ...base, fulfillmentKey: hash, fulfillmentCommitment: hash })).toBe(true);
    for (const bad of [{ fulfillmentKey: hash }, { fulfillmentCommitment: hash }, { fulfillmentKey: hash, fulfillmentCommitment: "0" }, { fulfillmentKey: undefined, fulfillmentCommitment: undefined }, { fulfillmentKey: hash, fulfillmentCommitment: hash, value: "x" }]) {
      expect(isCheckoutOrder({ ...base, ...bad }), JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("the claim of the paying wallet", () => {
  const fields = { orderDigest: "a".repeat(64), transaction: "b".repeat(64) };
  const claim = signFulfillmentClaim(fields, payer.secretKey);
  it("holds for one wallet, one order and one transaction", () => {
    expect(claim).toHaveLength(3_228);
    expect(verifyFulfillmentClaim(claim, fields, payer.publicKey)).toBe(true);
    expect(verifyFulfillmentClaim(claim, fields, stranger.publicKey)).toBe(false);
    expect(verifyFulfillmentClaim(claim, { ...fields, orderDigest: "c".repeat(64) }, payer.publicKey)).toBe(false);
    expect(verifyFulfillmentClaim(claim, { ...fields, transaction: "c".repeat(64) }, payer.publicKey)).toBe(false);
    for (const bad of [undefined, null, "", 1, [], claim.slice(4), "!".repeat(3_228)]) expect(verifyFulfillmentClaim(bad, fields, payer.publicKey)).toBe(false);
  });
});

describe("unlockFulfillment", () => {
  it("opens a purchase, also with a key that was saved as JSON", async () => {
    const bought = await purchase();
    const saved = JSON.parse(JSON.stringify(bought.unlockKey)) as UnlockKey;
    expect(await open({ ...bought, unlockKey: saved })).toEqual({ unlocked: true, fulfillment: { kind: "url", label: "Files", value: "https://example.com/a" } });
    expect(fulfillmentKeyHash(unlockKeyPair(saved).publicKey)).toBe(bought.order.fulfillmentKey);
  });
  it("says why it can't", async () => {
    const bought = await purchase(), other = await purchase();
    const cases: Array<[string, object]> = [
      ["wrong_unlock_key", { unlockKey: other.unlockKey }], ["order_mismatch", { order: other.order }], ["invalid_envelope", { envelope: null }], ["invalid_envelope", { envelope: { ...bought.envelope, extra: 1 } }],
      ["invalid_envelope", { envelope: other.envelope }], ["decryption_failed", { envelope: { ...other.envelope, receiptId: bought.receipt.hash } }],
      ["decryption_failed", { envelope: { ...bought.envelope, ciphertext: `${bought.envelope.ciphertext[0] === "A" ? "B" : "A"}${bought.envelope.ciphertext.slice(1)}` } }],
    ];
    for (const [reason, change] of cases) expect(await open({ ...bought, ...change }), reason).toEqual({ unlocked: false, reason });
    expect((await open(bought, deriveMlDsa65Keypair(new Uint8Array(32).fill(9)).publicKey)).unlocked).toBe(false);
  });
  it.each([
    ["another value", { ...secret, value: "https://evil.example/" }, fulfillmentCommitment(secret)], ["a link that runs code", { ...secret, value: "javascript:alert(1)" }], ["a link over http", { ...secret, value: "http://example.com" }],
    ["a link with a password", { ...secret, value: "https://a:b@example.com" }], ["an unknown kind", { ...secret, kind: "html" }], ["no salt", { v: 1, kind: "text", label: null, value: "x" }], ["a value that isn't text", { ...secret, kind: "text", value: {} }], ["another version", { ...secret, v: 2 }], ["null", null],
  ])("refuses %s, although it was encrypted to the buyer", async (_, document, commitment?: string) => {
    expect(await open(await purchase(document, commitment))).toEqual({ unlocked: false, reason: "fulfillment_mismatch" });
  });
  it("throws for what is no unlock key", async () => {
    const bought = await purchase();
    const { unlockKey } = bought;
    for (const bad of [null, {}, { ...unlockKey, v: "x" }, { ...unlockKey, seed: "AAAA" }, { ...unlockKey, seed: "!".repeat(88) }, { ...unlockKey, seed: bytesToBase64(new Uint8Array(64)) }, { ...unlockKey, fulfillmentKey: "0".repeat(64) }]) {
      await expect(open({ ...bought, unlockKey: bad as UnlockKey })).rejects.toThrow("This is not a PQ402 unlock key");
    }
  });
  it("shows only plain https addresses as links", () => {
    expect(["https://example.com", "https://example.com:8443/a?b#c"].every(isFulfillmentUrl)).toBe(true);
    expect(["", "example.com", "//example.com", "http://example.com", "ftp://example.com", "javascript:1", "data:text/html,x", "https://a@example.com"].some(isFulfillmentUrl)).toBe(false);
  });
});
