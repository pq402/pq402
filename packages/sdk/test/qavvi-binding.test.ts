import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentFromKeypair,
  bridgeFetch,
  bridgeMemo,
  bytesToHex,
  bytesToUtf8,
  createFacilitator,
  createPaywall,
  decodeHeaderJson,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  mainnetWalletFromSecretKey,
  MemoryPaymentStore,
  NETWORK_MAINNET_BRIDGE,
  prepareBridgePayment,
  qavviReviewChallenge,
  qavviReviewDigest,
  sha256Hash,
  signBridgeAuthorization,
  signDeliveryReceipt,
  utf8ToBytes,
  verifyBridgeAuthorization,
  verifyDeliveryReceipt,
  verifyQavviReviewBinding,
  type BridgePaymentOptions,
  type Facilitator,
  type PaymentPayload,
  type SignedDeliveryReceipt,
} from "../src/index.js";
import type { BridgePaymentPayload } from "../src/x402/types.js";
import { createQavviBridgeReview, type QavviBridgeReview } from "../src/qavvi/index.js";
import { FakeMainnet } from "./fake-mainnet.js";
import { FakeRpc } from "./fake-rpc.js";
import { fakeEvidence } from "./fake-qavvi.js";

/** Only Qavvi's call to its server is replaced. */
const qavvi = vi.hoisted(() => ({ sol: vi.fn() }));
vi.mock("@qavvi/capsules/payment", () => ({ reviewMainnetPayment: qavvi.sol }));

const fill = (n: number) => new Uint8Array(32).fill(n);
const buyer = mainnetWalletFromSecretKey(fill(21));
const seller = mainnetWalletFromSecretKey(fill(22)).address;
const keypair = deriveMlDsa44Keypair(fill(1));
const receiptKey = deriveMlDsa65Keypair(fill(2));
const authorizationKey = deriveMlDsa65Keypair(fill(24));
const PRICE = 1_000_000n;
const URL_A = "https://shop.test/report";
const API = "https://facilitator.test/api/v1";
const fields = {
  payTo: seller, amount: "5", asset: "SOL", resource: URL_A, nonce: "bm9uY2U=", expiresAt: "2030-01-01T00:00:00.000Z",
};

let chain: FakeMainnet;
let facilitator: Facilitator;
let lastPayload: PaymentPayload | undefined;
let change: (payload: PaymentPayload) => void;

beforeEach(() => {
  chain = new FakeMainnet();
  chain.sol.set(buyer.address, 1_000_000_000n);
  facilitator = createFacilitator({
    keys: { mldsa44: { ...agentFromKeypair(keypair), keypair }, mldsa65: receiptKey, ephemeral: false },
    rpc: new FakeRpc(), store: new MemoryPaymentStore(), mainnetRpc: chain.rpc(), payTo: seller, autoAirdrop: false,
  });
  change = () => undefined;
  qavvi.sol.mockReset().mockImplementation(async ({ sender, recipient, lamports, challenge }) => ({
    review: { ...fakeEvidence({ sender, recipient, lamports, challenge }), note: "é" },
    transfer: { sender, recipient, lamports, recentBlockhash: blockhash, format: "v0" },
    workerPin: "pin",
    expiresAt: Date.now() + 60_000,
  }));
});
let blockhash = "";

function shop() {
  const paywall = createPaywall({ networks: [NETWORK_MAINNET_BRIDGE], payTo: seller, priceLamports: PRICE, facilitator });
  return (async (input, init) => {
    if (String(input) === `${API}/status`) return Response.json(await facilitator.getStatus());
    if (!init?.body) return paywall(new Request(input, init), () => new Response("report"));
    const { paymentPayload } = JSON.parse(String(init.body)) as { paymentPayload: PaymentPayload };
    change(paymentPayload);
    lastPayload = paymentPayload;
    return paywall(new Request(input, { ...init, body: JSON.stringify({ paymentPayload }) }), () => new Response("report"));
  }) as typeof fetch;
}
const options = (over: Partial<BridgePaymentOptions> = {}): BridgePaymentOptions => ({
  wallet: buyer, authorizationKey, rpc: chain.rpc(), api: API, maxLamports: PRICE, fetch: shop(), ...over,
});
/** The real hook, told which blockhash the payment uses so that the stand-in server can repeat it. */
const reviewed = (keep?: (review: QavviBridgeReview) => void): BridgePaymentOptions["review"] => (request) => {
  blockhash = request.recentBlockhash;
  return createQavviBridgeReview({ onReview: keep })(request);
};
const authorizationOf = (payload: PaymentPayload) => (payload.payload as BridgePaymentPayload).authorization;

describe("a payment with a bound review", () => {
  it("binds the digest in the authorization, the memo and the receipt", async () => {
    let review!: QavviBridgeReview;
    const signTransaction = vi.fn(buyer.signTransaction);
    const beforeSign = vi.fn();
    const { response, receipt, receiptProblem, payment } = await bridgeFetch(URL_A, undefined, options({
      wallet: { address: buyer.address, signTransaction },
      beforeSign,
      review: reviewed((given) => {
        expect(signTransaction).not.toHaveBeenCalled();
        expect(beforeSign).not.toHaveBeenCalled();
        review = given;
      }),
    }));
    expect(await response.text()).toBe("report");
    expect(receiptProblem).toBeNull();
    const authorization = authorizationOf(payment!.payload);
    const digest = qavviReviewDigest(review.evidence);
    expect(authorization.fields.qavviCapsuleReview).toBe(digest);
    expect(receipt!.fields).toMatchObject({ qavviCapsuleReview: digest, authorizationHash: authorization.hash });
    expect(verifyBridgeAuthorization(authorization).valid).toBe(true);
    expect(verifyDeliveryReceipt(receipt!, receiptKey.publicKey).valid).toBe(true);
    // The review named the hash from before its digest was added, and the wallet signed the final one.
    expect(review.challenge).toBe(qavviReviewChallenge(authorization.fields));
    expect(review.challenge).not.toBe(authorization.hash);
    expect(bytesToUtf8(payment!.signedTransaction)).toContain(bridgeMemo(authorization.hash));
    expect(beforeSign.mock.calls[0]![0].authorization).toEqual(authorization);

    const { evidence } = review;
    const { transactionDigest, qavviVerdict: verdict } = authorization.fields;
    expect(verdict).toMatchObject({ txDigest: transactionDigest, reviewedAt: "2026-12-26T12:00:00.123Z" });
    expect(receipt!.fields.qavviVerdict).toEqual(verdict);
    expect(transactionDigest).toMatch(/^[0-9a-f]{64}$/);
    const key = { receiptKey: receiptKey.publicKey };
    expect(verifyQavviReviewBinding({ evidence, authorization, receipt: receipt!, ...key })).toEqual({ valid: true, digest, challengeChecked: true, transactionDigest, transactionChecked: false, verdict });
    expect(verifyQavviReviewBinding({ evidence, authorization, transaction: payment!.signedTransaction })).toMatchObject({ valid: true, transactionChecked: true });
    expect(verifyQavviReviewBinding({ evidence, authorization }).valid).toBe(true);
    // A receipt alone can't show which hash the review should name, and the answer says so.
    expect(verifyQavviReviewBinding({ evidence, receipt: receipt!, ...key })).toEqual({ valid: true, digest, challengeChecked: false, transactionDigest, transactionChecked: false, verdict });
    // Saved as JSON and read back, in another key order.
    const saved = Object.fromEntries(Object.entries(JSON.parse(JSON.stringify(evidence))).reverse());
    expect(verifyQavviReviewBinding({ evidence: saved, authorization }).valid).toBe(true);
  });

  it.each<[string, BridgePaymentOptions["review"]]>([
    ["fails", () => Promise.reject(new Error("no"))],
    ["is for another payment", () => ({ evidence: { challenge: "ab".repeat(32) } })],
    ["is missing", (() => undefined) as never],
    ["isn't plain JSON", ({ challenge }) => ({ evidence: { challenge, at: new Date() } })],
  ])("signs nothing if the review %s", async (_name, review) => {
    const signTransaction = vi.fn(buyer.signTransaction);
    const beforeSign = vi.fn();
    await expect(bridgeFetch(URL_A, undefined, options({ wallet: { address: buyer.address, signTransaction }, beforeSign, review }))).rejects.toThrow();
    expect(signTransaction).not.toHaveBeenCalled();
    expect(beforeSign).not.toHaveBeenCalled();
    expect(chain.calls).not.toContain("sendTransaction");
  });

  it("can't be changed by the review hook", async () => {
    const { receipt } = await bridgeFetch(URL_A, undefined, options({
      review: ({ fields: given, terms, challenge }) => {
        given.payTo = terms.payTo = buyer.address;
        return { evidence: { challenge } };
      },
    }));
    expect(receipt!.fields.payTo).toBe(seller);
  });

  it.each<[string, (auth: { fields: Record<string, unknown> }) => void, string]>([
    ["another digest", ({ fields: f }) => (f.qavviCapsuleReview = "0".repeat(64)), "invalid_signature"],
    ["no digest", ({ fields: f }) => delete f.qavviCapsuleReview, "invalid_signature"],
    ["a malformed digest", ({ fields: f }) => (f.qavviCapsuleReview = "AB"), "invalid_authorization"],
    ["a null digest", ({ fields: f }) => (f.qavviCapsuleReview = null), "invalid_authorization"],
    ["an object", ({ fields: f }) => (f.qavviCapsuleReview = {}), "invalid_authorization"],
  ])("is refused by the facilitator if someone puts in %s", async (_name, tamper, reason) => {
    change = (payload) => tamper(authorizationOf(payload) as never);
    const { response, receipt } = await bridgeFetch(URL_A, undefined, options({ review: ({ challenge }) => ({ evidence: { challenge } }) }));
    expect(response.status).toBe(402);
    expect(((await response.json()) as { error: string }).error).toBe(reason);
    expect(receipt).toBeNull();
  });

  it("reports a receipt that leaves the review out", async () => {
    const pay = shop();
    const { receiptProblem } = await bridgeFetch(URL_A, undefined, options({
      review: ({ challenge }) => ({ evidence: { challenge } }),
      fetch: (async (input, init) => {
        const response = await pay(input, init);
        const header = response.headers.get("x-pq402-receipt");
        if (!header) return response;
        const rest = { ...decodeHeaderJson<SignedDeliveryReceipt>(header).fields };
        delete rest.qavviCapsuleReview;
        const headers = new Headers(response.headers);
        headers.set("x-pq402-receipt", btoa(JSON.stringify(signDeliveryReceipt(rest, receiptKey))));
        return new Response(response.body, { headers });
      }) as typeof fetch,
    }));
    expect(receiptProblem).toBe("for another review");
  });
});

describe("the check of private evidence", () => {
  const evidenceFor = (challenge: string) => ({ version: "v1", capsule: { x: 1 }, challenge });
  const expires = { ...fields };
  const plain = signBridgeAuthorization(expires, authorizationKey);
  const evidence = evidenceFor(plain.hash);
  const digest = qavviReviewDigest(evidence);
  const authorization = signBridgeAuthorization({ ...expires, qavviCapsuleReview: digest }, authorizationKey);
  const receiptFor = (over = {}) => signDeliveryReceipt({
    mode: NETWORK_MAINNET_BRIDGE, network: NETWORK_MAINNET_BRIDGE, transaction: "t", payer: buyer.address, payTo: seller, amount: "5", asset: "SOL",
    resource: URL_A, settledAt: "2026-01-01T00:00:00.000Z", authorizationHash: authorization.hash, qavviCapsuleReview: digest, ...over,
  }, receiptKey);

  it("hashes a domain, a zero byte and canonical JSON", () => {
    const text = `pq402-qavvi-review-v1\0{"capsule":{"x":1},"challenge":"${plain.hash}","version":"v1"}`;
    expect(digest).toBe(bytesToHex(sha256Hash(utf8ToBytes(text))));
  });

  it("isn't circular: the challenge is the hash without the digest", () => {
    expect(qavviReviewChallenge(authorization.fields)).toBe(plain.hash);
    expect(qavviReviewChallenge(plain.fields)).toBe(plain.hash);
    expect(verifyQavviReviewBinding({ evidence, authorization, receipt: receiptFor() })).toMatchObject({ valid: true, challengeChecked: true });
    // Evidence that names the final hash can't come from a review before it.
    const late = evidenceFor(authorization.hash);
    const wrong = signBridgeAuthorization({ ...expires, qavviCapsuleReview: qavviReviewDigest(late) }, authorizationKey);
    expect(verifyQavviReviewBinding({ evidence: late, authorization: wrong })).toMatchObject({ reason: "review_challenge_mismatch" });
  });

  it.each<[string, Partial<Parameters<typeof verifyQavviReviewBinding>[0]>, string]>([
    ["other evidence", { evidence: { ...evidence, version: "v2" } }, "review_digest_mismatch"],
    ["evidence that isn't an object", { evidence: "text" }, "invalid_evidence"],
    ["a changed digest", { authorization: { ...authorization, fields: { ...authorization.fields, qavviCapsuleReview: "0".repeat(64) } } }, "invalid_authorization"],
    ["an authorization without a review", { authorization: plain }, "no_review_digest"],
    ["a receipt for another authorization", { receipt: receiptFor({ authorizationHash: plain.hash }) }, "authorization_mismatch"],
    ["a receipt without a review", { receipt: receiptFor({ qavviCapsuleReview: undefined }) }, "no_review_digest"],
    ["a receipt with another digest", { receipt: receiptFor({ qavviCapsuleReview: "0".repeat(64) }) }, "review_digest_mismatch"],
    ["a receipt from another key", { receipt: receiptFor(), receiptKey: authorizationKey.publicKey }, "invalid_receipt"],
  ])("refuses %s", (_name, over, reason) => {
    expect(verifyQavviReviewBinding({ evidence, authorization, ...over })).toMatchObject({ valid: false, reason, challengeChecked: false });
  });

  it("needs something to check against, and a well-formed digest to sign", () => {
    expect(() => verifyQavviReviewBinding({ evidence })).toThrow("authorization, the receipt");
    for (const bad of ["", "AB".repeat(32), "a".repeat(63)]) {
      expect(() => signBridgeAuthorization({ ...expires, qavviCapsuleReview: bad }, authorizationKey)).toThrow("64 lowercase hex");
    }
  });
});

describe("a payment without a review is what it was in 0.6.0", () => {
  it("has the same fields, in the authorization and in the receipt", async () => {
    const { receipt, receiptProblem } = await bridgeFetch(URL_A, undefined, options());
    expect(receiptProblem).toBeNull();
    expect(Object.keys(authorizationOf(lastPayload!).fields)).toEqual(["network", "payerPublicKey", "payTo", "amount", "asset", "resource", "nonce", "expiresAt"]);
    expect(Object.keys(receipt!.fields)).toEqual(["mode", "network", "transaction", "payer", "payTo", "amount", "asset", "resource", "authorizationHash", "settledAt"]);
  });

  it("has the hash and signature that 0.6.0 made for the same fields", () => {
    // Printed by @pq402xyz/sdk 0.6.0 with this seed and deterministic signing.
    const signed = signBridgeAuthorization(fields, authorizationKey, { deterministic: true });
    expect(signed.hash).toBe("693c38034f266f4aa1250b7872cdaac64ff7634c819b7d993dbe0e1f85514aa6");
    expect(bytesToHex(sha256Hash(utf8ToBytes(signed.signature)))).toBe("e0f91d7270ca463d6cbd81773c14b65189abd05f1e3d61e5833c1c00d7f2c929");
  });

  it("accepts old receipts, and says that they name no review", () => {
    const hosted = decodeHeaderJson<SignedDeliveryReceipt>(readFileSync(new URL("../../mcp/test/hosted-receipt.txt", import.meta.url), "utf8").trim());
    expect(verifyDeliveryReceipt(hosted).valid).toBe(true);
    expect(verifyQavviReviewBinding({ evidence: {}, receipt: hosted })).toMatchObject({ valid: false, reason: "no_review_digest" });
  });

  it("asks beforeSign once, with a signed authorization", async () => {
    const first = await shop()(URL_A);
    const beforeSign = vi.fn();
    await prepareBridgePayment(URL_A, first, options({ beforeSign }));
    expect(verifyBridgeAuthorization(beforeSign.mock.calls[0]![0].authorization).valid).toBe(true);
  });
});
