import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bytesToBase64, deriveMlDsa65Keypair, digestBridgeTransaction, buildBridgeTransaction, base58Encode, mainnetWalletFromSecretKey, NETWORK_EDGENET_PQ, NETWORK_MAINNET_BRIDGE, orderDigest, qavviReviewChallenge, qavviReviewDigest,
  signBridgeAuthorization, signDeliveryReceipt, verifyBridgeAuthorization, type CheckoutOrder, type DeliveryReceiptFields,
} from "@pq402xyz/sdk";
import { fetchReceipt, readVerifyRequest } from "@/lib/receipt-link";
import { SAMPLE_RECEIPT, checkReview, verifyInput, verifyReceipt } from "@/lib/verify-proof";

/** Attacks on /verify. */
const fill = (n: number) => new Uint8Array(32).fill(n);
const key = deriveMlDsa65Keypair(fill(7));
const issuerKey = bytesToBase64(key.publicKey);
const thief = mainnetWalletFromSecretKey(fill(32)).address;
const sign = (over: Partial<DeliveryReceiptFields> = {}) => signDeliveryReceipt({ ...SAMPLE_RECEIPT.fields, ...over }, key);
afterEach(() => vi.unstubAllGlobals());

describe("what the page says", () => {
  it("an order that never was on PQ402 Pay can be signed for, so the page says who supplied it", async () => {
    // The digest gets into a real receipt through /settle: see redteam-receipts.test.ts in the SDK.
    const order: CheckoutOrder = {
      v: 1, checkoutId: "cs_someone_elses", mode: "invoice", merchantName: "A Well-Known Shop", title: "Invoice 1, paid", invoiceNumber: "1", lineItems: [{ description: "Car", quantity: 1, unitAmount: "1" }],
      subtotal: "1", discount: "0", total: "1", network: NETWORK_EDGENET_PQ, asset: "SOL", payTo: thief, splits: null, customerCommitment: null, creditSessionId: null,
    };
    const receipt = sign({ payTo: thief, amount: "1", order: orderDigest(order) });
    const proof = await verifyInput(JSON.stringify({ receipt, order }), { issuerKey });
    expect(proof).toMatchObject({ ok: true, status: "genuine", order: { merchantName: "A Well-Known Shop" } });
    expect(proof.checks.map((check) => check.state)).toEqual(["pass", "pass", "pass", "pass"]);
    expect(proof.checks.at(-1)!.detail).toContain("doesn’t show that the checkout exists");
  });

  it("the transaction digest is named as such, and the page says that no transaction was compared", () => {
    const authorizationKey = deriveMlDsa65Keypair(fill(24));
    const base = { payTo: thief, amount: "5", asset: "SOL", resource: "https://shop.test/a", nonce: "bg==", expiresAt: "2030-01-01T00:00:00.000Z", transactionDigest: "0".repeat(64) };
    const draft = signBridgeAuthorization(base, authorizationKey);
    const evidence = { version: "v1", challenge: qavviReviewChallenge(draft.fields) };
    const authorization = signBridgeAuthorization({ ...base, qavviCapsuleReview: qavviReviewDigest(evidence) }, authorizationKey);
    expect(verifyBridgeAuthorization(authorization).valid).toBe(true);
    const receipt = sign({ mode: NETWORK_MAINNET_BRIDGE, network: NETWORK_MAINNET_BRIDGE, authorizationHash: authorization.hash, qavviCapsuleReview: authorization.fields.qavviCapsuleReview!, transactionDigest: base.transactionDigest });
    expect(checkReview(receipt, JSON.stringify({ evidence, authorization })).find((check) => check.label === "Transaction digest")?.detail).toContain("No transaction was compared here");
    // The digest of zeros is no transaction's.
    const real = digestBridgeTransaction(buildBridgeTransaction({ payer: mainnetWalletFromSecretKey(fill(21)).address, payTo: thief, asset: "SOL", amount: 5n, authorizationHash: authorization.hash, recentBlockhash: base58Encode(fill(8)) }));
    expect(real.transactionDigest).not.toBe(base.transactionDigest);
  });

  it("holds: two receipts, two orders or a name twice never show one and check the other", async () => {
    const [good, other] = [sign(), sign({ amount: "7" })];
    const forged = { ...good.fields, amount: "999" };
    expect(await verifyInput(JSON.stringify({ receipt: good, fields: forged, signature: "x", publicKey: "y", hash: "z" }), { issuerKey })).toMatchObject({ status: "genuine", receipt: { fields: { amount: good.fields.amount } } });
    const twice = JSON.stringify({ receipt: good }).replace(/}$/, `,"receipt":${JSON.stringify(other)}}`);
    expect(await verifyInput(twice, { issuerKey })).toMatchObject({ ok: false, status: "invalid" });
    expect(await verifyInput(btoa(twice), { issuerKey })).toMatchObject({ ok: false, status: "invalid" });
    for (const receipt of [0, "", false, null]) expect(await verifyInput(JSON.stringify({ ...good, receipt }), { issuerKey })).toMatchObject({ status: "genuine", receipt: good });
    for (const receipt of [1, "x", true, [good]]) await expect(verifyInput(JSON.stringify({ ...good, receipt }), { issuerKey })).rejects.toThrow("not a PQ402 receipt");
    expect(verifyReceipt(good, issuerKey, undefined, JSON.stringify({ ...good, hash: "0".repeat(64) }))).toMatchObject({ ok: false });
  });
});

describe("links", () => {
  const id = "ab".repeat(32);
  it.each([
    `https://pq402.com@evil.test/receipt/${id}`, `https://evil.test/receipt/${id}`, `https://pq402.com.evil.test/receipt/${id}`, `https://pq402.com:8443/receipt/${id}`, `https://pq402.com/receipt/${id}/../../settle`,
    `https://pq402.com/receipt/..%2f..%2f${id}`, `https://pq402.com/receipt/${id}%2f..`, `https://pq402.com/receipt/${id.toUpperCase()}`, `https://pq402.com//evil.test/receipt/${id}`, `https://pq402.com/x?u=/receipt/${id}`,
    `https://xn--pq402-.com/receipt/${id}`, `https://pq402.com\\@evil.test/receipt/${id}`,
  ])("holds: %s asks for nothing", (link) => {
    expect(() => readVerifyRequest(link, "pq402.com")).toThrow();
  });

  it("holds: only an ID of 64 hex characters ever reaches fetch, on this site, without cookies or redirects", async () => {
    const receipt = sign();
    const asked = vi.fn(async () => new Response(JSON.stringify(receipt)));
    vi.stubGlobal("fetch", asked);
    for (const link of [`https://user:pass@pq402.com/receipt/${receipt.hash}?next=//evil.test#x`, `https://localhost:3492/api/v1/pay/receipts/${receipt.hash}`]) {
      const request = readVerifyRequest(link, "localhost:3492");
      expect(request).toEqual({ kind: "receipt-id", value: receipt.hash });
      await fetchReceipt(request.value);
    }
    expect(asked.mock.calls).toEqual(Array.from({ length: 2 }, () => [`/api/v1/pay/receipts/${receipt.hash}`, { cache: "no-store", credentials: "omit", redirect: "error" }]));
    // An answer with another receipt, or one that only claims the ID.
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(sign({ amount: "7" }))));
    await expect(fetchReceipt(receipt.hash)).rejects.toThrow("another receipt");
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ ...sign({ amount: "7" }), hash: receipt.hash })));
    expect(await verifyInput(await fetchReceipt(receipt.hash), { issuerKey })).toMatchObject({ ok: false, status: "invalid" });
  });
});
