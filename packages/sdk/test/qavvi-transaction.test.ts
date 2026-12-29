import { readFileSync, readdirSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentFromKeypair, ASSET_USDC, base58Encode, bridgeFetch, buildBridgeTransaction, checkBridgeInstructions, checkQavviVerdict,
  checkSignedBridgeTransaction, concatBytes, createFacilitator, createPaymentPayload, createPaywall, decodeHeaderJson, deriveMlDsa44Keypair, deriveMlDsa65Keypair,
  digestBridgeTransaction, EdgenetRpc, encodeHeaderJson, findTypedSignerAddress, inspectBridgeTransaction, mainnetWalletFromSecretKey, MemoryPaymentStore, NETWORK_EDGENET_PQ, NETWORK_LOCAL_SIM, NETWORK_MAINNET_BRIDGE, PAY_TO_SPLITS, pq402Fetch,
  prepareBridgePayment, qavviPolicyHash, qavviReviewDigest, signBridgeAuthorization, SCHEME_EXACT_SPLIT, signDeliveryReceipt, splitAmounts, utf8ToBytes, verifyQavviReviewBinding, verifyReceipt,
  type BridgePaymentOptions, type BridgeReviewRequest, type Facilitator, type FacilitatorRequest, type PaymentRequired, type SignedDeliveryReceipt,
} from "../src/index.js";
import { createQavviBridgeReview, createQavviEdgenetGuard, QavviPolicyError, type QavviEdgenetReview, type QavviTransactionReview } from "../src/qavvi/index.js";
import { createPq402Fetch } from "../src/agents/index.js";
import { qavviVerdict } from "../src/qavvi/verdict.js";
import { FakeMainnet } from "./fake-mainnet.js";
import { fakeEvidence } from "./fake-qavvi.js";
import { FakeRpc } from "./fake-rpc.js";

/**
 * Bridge Mode: only the calls that ask Qavvi's server are replaced. Edgenet: the real package talks to a real worker of its
 * own, which runs here with its own key instead of Qavvi's, and without the Intel hardware.
 */
const qavvi = vi.hoisted(() => ({ sol: vi.fn(), usdc: vi.fn(), worker: null as null | { fingerprint: string }, hardware: true, requests: 0 }));
vi.mock("@qavvi/capsules/payment", () => ({ reviewMainnetPayment: qavvi.sol }));
vi.mock("@qavvi/capsules/usdc", async (original) => ({ ...(await original<object>()), reviewMainnetUsdcPayment: qavvi.usdc }));
vi.mock("@qavvi/capsules/tdx/verify", () => ({ createTdxVerifier: () => async () => qavvi.hardware }));
vi.mock("@qavvi/capsules/http", () => ({ capsuleHttpTransport: () => { qavvi.requests += 1; return qavvi.worker; } }));
vi.mock("@qavvi/capsules", async (original) => {
  const real = await original<typeof import("@qavvi/capsules")>();
  const here = <T extends object>(options: T) => ({ ...options, workerPin: qavvi.worker!.fingerprint });
  return { ...real, reviewSolanaTransaction: (o: never) => real.reviewSolanaTransaction(here(o) as never), inspectSolanaTransaction: (o: never) => real.inspectSolanaTransaction(here(o) as never) };
});

const fill = (n: number) => new Uint8Array(32).fill(n);
const buyer = mainnetWalletFromSecretKey(fill(21));
const [seller, partner, thief] = [22, 23, 25].map((n) => mainnetWalletFromSecretKey(fill(n)).address) as [string, string, string];
const keypair = deriveMlDsa44Keypair(fill(1));
const receiptKey = deriveMlDsa65Keypair(fill(2));
const authorizationKey = deriveMlDsa65Keypair(fill(24));
const PRICE = 1_000_000n;
const URL_A = "https://shop.test/report";
const API = "https://facilitator.test/api/v1";
const HASH = "ab".repeat(32);
const recentBlockhash = base58Encode(fill(8));
const SHARES = [{ payTo: seller, bps: 7_500 }, { payTo: partner, bps: 2_500 }];
const splits = splitAmounts(PRICE, SHARES);
const terms = { payer: buyer.address, payTo: seller, asset: "SOL", amount: PRICE, authorizationHash: HASH };

type Build = Parameters<typeof buildBridgeTransaction>[0];
const build = (over: Partial<Build> = {}) => buildBridgeTransaction({ ...terms, recentBlockhash, ...over });
const sign = (wire: Uint8Array) => buyer.signTransaction(wire) as Uint8Array;
/** Adds an instruction at the end. `program` is counted from the end of the account list: 1 is Compute Budget, 2 is Memo, 3 is System. */
function withInstruction(wire: Uint8Array, program: number, accounts: number[], data: Uint8Array): Uint8Array {
  const keys = wire[68]!;
  const count = 69 + 32 * keys + 32;
  return concatBytes(wire.subarray(0, count), Uint8Array.of(wire[count]! + 1), wire.subarray(count + 1), Uint8Array.of(keys - program, accounts.length, ...accounts, data.length), data);
}
const transferData = Uint8Array.of(2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0);

let chain: FakeMainnet;
let facilitator: Facilitator;
beforeEach(() => {
  chain = new FakeMainnet();
  chain.sol.set(buyer.address, 1_000_000_000n);
  for (const [who, amount] of [[buyer.address, 5_000_000n], [seller, 0n], [partner, 0n]] as const) chain.usdc.set(who, amount);
  facilitator = createFacilitator({
    keys: { mldsa44: { ...agentFromKeypair(keypair), keypair }, mldsa65: receiptKey, ephemeral: false },
    rpc: new FakeRpc(), store: new MemoryPaymentStore(), mainnetRpc: chain.rpc(), payTo: seller, autoAirdrop: false,
  });
  let n = 0;
  const answer = (asked: { sender: string; recipient: string; lamports?: string; amount?: string; challenge: string }, mint?: string) => ({
    review: fakeEvidence(asked, String((n += 1)).repeat(64), Date.parse("2026-12-26T12:00:00.000Z") + n),
    transfer: { ...asked, recentBlockhash: blockhash, format: "v0", mint },
    workerPin: "pin", expiresAt: Date.now() + 60_000 + n,
  });
  qavvi.sol.mockReset().mockImplementation(async (asked) => answer(asked));
  qavvi.usdc.mockReset().mockImplementation(async (asked) => answer(asked, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"));
});
let blockhash = "";
const reviewed = (keep?: (review: QavviTransactionReview) => void): BridgePaymentOptions["review"] => (request) => {
  blockhash = request.recentBlockhash;
  return createQavviBridgeReview({ onReview: keep })(request);
};
function options(over: Partial<BridgePaymentOptions> = {}, split = false): BridgePaymentOptions {
  const paywall = createPaywall({ networks: [NETWORK_MAINNET_BRIDGE], payTo: seller, priceLamports: PRICE, priceUsdc: PRICE, facilitator });
  const terms = { scheme: SCHEME_EXACT_SPLIT, network: NETWORK_MAINNET_BRIDGE, amount: String(PRICE), asset: over.maxUsdc ? ASSET_USDC : "SOL", payTo: PAY_TO_SPLITS, maxTimeoutSeconds: 60, extra: { splits, receiptPublicKey: Buffer.from(receiptKey.publicKey).toString("base64") } };
  const answer = (request: Request) => paywall(request, () => new Response("report"));
  const fetch = (async (input, init) => {
    if (String(input) === `${API}/status`) return Response.json(await facilitator.getStatus());
    if (!split) return answer(new Request(input, init));
    if (!init?.body) return Response.json({}, { status: 402, headers: { "payment-required": encodeHeaderJson({ x402Version: 2, resource: { url: URL_A }, accepts: [terms] }) } });
    const { paymentPayload } = JSON.parse(String(init.body)) as { paymentPayload: FacilitatorRequest["paymentPayload"] };
    const { receipt, errorReason } = await facilitator.settle({ x402Version: 2, paymentPayload, paymentRequirements: terms });
    return receipt ? new Response("report", { headers: { "x-pq402-receipt": encodeHeaderJson(receipt) } }) : Response.json({ error: errorReason }, { status: 402 });
  }) as typeof globalThis.fetch;
  return { wallet: buyer, authorizationKey, rpc: chain.rpc(), api: API, maxLamports: PRICE, fetch, ...over };
}

describe("every instruction of a Bridge Mode transaction", () => {
  it("is decoded, in order", () => {
    const wire = build({ splits });
    const found = inspectBridgeTransaction(wire);
    expect(found).toMatchObject({ payer: buyer.address, recentBlockhash, ...digestBridgeTransaction(wire) });
    const transfer = (payTo: string, amount: string) => ({ type: "transfer", asset: "SOL", authority: buyer.address, source: buyer.address, destination: payTo, amount });
    expect(found.instructions).toEqual([
      { type: "compute-unit-limit", units: 100_000 }, { type: "compute-unit-price", microLamports: "10000" },
      transfer(seller, "750000"), transfer(partner, "250000"), { type: "memo", authorizationHash: HASH },
    ]);
    expect(found.transactionBlake3).toMatch(/^[0-9a-f]{64}$/);
    // Like the SHA-256, it doesn't depend on the authorization's hash.
    expect(inspectBridgeTransaction(build({ splits, authorizationHash: "cd".repeat(32) })).transactionBlake3).toBe(found.transactionBlake3);
    expect(inspectBridgeTransaction(build({ splits, computeUnitPrice: 1n })).transactionBlake3).not.toBe(found.transactionBlake3);
  });

  it("names the wallet that owns the USDC, and the reference", () => {
    const reference = base58Encode(fill(77));
    const [, , transfer] = inspectBridgeTransaction(build({ asset: ASSET_USDC, reference })).instructions;
    expect(transfer).toMatchObject({ type: "transfer", asset: ASSET_USDC, authority: buyer.address, amount: String(PRICE), reference });
    expect(checkBridgeInstructions(build({ asset: ASSET_USDC, reference }), { ...terms, asset: ASSET_USDC }).ok).toBe(true);
  });

  it.each<[string, Uint8Array]>([
    ["another recipient", build({ payTo: thief })],
    ["another amount", build({ amount: PRICE + 1n })],
    ["another payer", build({ payer: partner })],
    ["another asset", build({ asset: ASSET_USDC })],
    ["a tampered memo", build({ authorizationHash: "ac".repeat(32) })],
    ["another priority fee", build({ computeUnitPrice: 5_000_000n })],
    ["a share for someone else", build({ splits })],
    ["a second transfer", withInstruction(build(), 3, [0, 1], transferData)],
    ["a second memo", withInstruction(build(), 2, [], utf8ToBytes(`pq402:${HASH}`))],
    ["another memo", withInstruction(build(), 2, [], utf8ToBytes("hello"))],
    ["a heap request", withInstruction(build(), 1, [], Uint8Array.of(1, 0, 128, 0, 0))],
    ["a second fee", withInstruction(build(), 1, [], Uint8Array.of(3, 1, 0, 0, 0, 0, 0, 0, 0))],
    ["no transaction", Uint8Array.of(1, 2, 3)],
  ])("is compared, so %s is refused", (_name, wire) => {
    expect(checkBridgeInstructions(wire, { ...terms, computeUnitPrice: 10_000n })).toEqual({ ok: false, reason: "unexpected_transaction_contents" });
  });

  it("refuses changed shares, and shares in another order", () => {
    const wire = build({ splits });
    expect(checkBridgeInstructions(wire, { ...terms, splits }).ok).toBe(true);
    expect(checkBridgeInstructions(wire, { ...terms, splits: [splits[1]!, splits[0]!], payTo: partner }).ok).toBe(false);
    expect(checkBridgeInstructions(wire, { ...terms, splits: splitAmounts(PRICE, [{ payTo: seller, bps: 7_600 }, { payTo: partner, bps: 2_400 }]) }).ok).toBe(false);
    expect(checkBridgeInstructions(wire, terms).ok).toBe(false);
  });
});

describe("the verdict of a review", () => {
  it.each<[string, Partial<BridgePaymentOptions>, boolean, number]>([
    ["SOL", {}, false, 1], ["USDC", { maxLamports: 0n, maxUsdc: PRICE }, false, 1], ["split SOL", {}, true, 2], ["split USDC", { maxLamports: 0n, maxUsdc: PRICE }, true, 2],
  ])("goes into the authorization and the receipt of a %s payment, and can be checked offline", async (_name, over, split, asked) => {
    let review!: QavviTransactionReview;
    const { response, receipt, receiptProblem, payment } = await bridgeFetch(URL_A, undefined, options({ ...over, review: reviewed((given) => { review = given; }) }, split));
    expect([response.status, receiptProblem]).toEqual([200, null]);
    expect(qavvi.sol.mock.calls.length + qavvi.usdc.mock.calls.length).toBe(asked);
    const { fields } = receipt!;
    const { qavviVerdict: verdict } = fields;
    expect(verdict).toEqual(review.verdict);
    expect(verdict!.txDigest).toBe(digestBridgeTransaction(payment!.signedTransaction).transactionDigest);
    // Anyone can compute the policy's hash from the public receipt.
    expect(verdict!.policyHash).toBe(qavviPolicyHash(fields));
    if (!split) expect(verdict!.verdictId).toBe("1".repeat(64));
    expect(verdict!.reviewedAt).toBe(`2026-12-26T12:00:00.00${asked}Z`);
    expect(checkQavviVerdict(fields)).toBeNull();
    expect(verifyReceipt(receipt!, { trustedKeys: receiptKey.publicKey }).valid).toBe(true);
    expect(review.inspection.instructions.filter((item) => item.type === "transfer")).toHaveLength(asked);
    const { authorization } = payment!.payload.payload as { authorization: ReturnType<typeof signBridgeAuthorization> };
    expect(verifyQavviReviewBinding({ evidence: review.evidence, authorization, receipt: receipt!, transaction: payment!.signedTransaction })).toMatchObject({ valid: true, challengeChecked: true, transactionChecked: true, verdict });
    expect(verifyQavviReviewBinding({ evidence: review.evidence, authorization })).toMatchObject({ valid: true, verdict });
    // Another review's evidence, or a changed receipt, doesn't pass.
    expect(verifyQavviReviewBinding({ evidence: { ...(review.evidence as object), x: 1 }, authorization }).valid).toBe(false);
    const forged = { ...receipt!, fields: { ...fields, qavviVerdict: { ...verdict!, verdictId: "0".repeat(64) } } };
    expect(verifyReceipt(forged, { trustedKeys: receiptKey.publicKey })).toMatchObject({ valid: false, reason: "invalid_receipt_signature" });
  });

  const base = { payer: buyer.address, payTo: seller, amount: "5", asset: "SOL", transactionDigest: HASH, qavviCapsuleReview: "cd".repeat(32) };
  const good = { verdictId: "1".repeat(64), policyHash: qavviPolicyHash(base), txDigest: HASH, reviewedAt: "2026-12-26T12:00:00.000Z" };
  it.each<[string, object, string | null]>([
    ["everything as it should be", {}, null],
    ["another recipient", { payTo: thief }, "policy_mismatch"],
    ["another amount", { amount: "6" }, "policy_mismatch"],
    ["another payer", { payer: thief }, "policy_mismatch"],
    ["an asset without a policy", { asset: "BONK" }, "policy_mismatch"],
    ["another transaction", { transactionDigest: "ef".repeat(32) }, "transaction_digest_mismatch"],
    ["no transaction digest", { transactionDigest: undefined }, "no_transaction_digest"],
    ["no review digest", { qavviCapsuleReview: undefined }, "no_review_digest"],
    ["another network", { network: NETWORK_EDGENET_PQ }, "policy_mismatch"],
    ["no verdict", { qavviVerdict: undefined }, "invalid_verdict"],
    ["an extra field", { qavviVerdict: { ...good, partner: true } }, "invalid_verdict"],
    ["a time in another spelling", { qavviVerdict: { ...good, reviewedAt: "2026-12-26" } }, "invalid_verdict"],
    ["an ID that isn't a hash", { qavviVerdict: { ...good, verdictId: "<b>" } }, "invalid_verdict"],
  ])("is compared with the payment: %s", (_name, over, reason) => {
    expect(checkQavviVerdict({ ...base, qavviVerdict: good, ...over })).toBe(reason);
  });

  it("can't be signed without the review's digest and the same transaction", () => {
    const fields = { payTo: seller, amount: "5", asset: "SOL", resource: URL_A, nonce: "bm9uY2U=", expiresAt: "2030-01-01T00:00:00.000Z", qavviVerdict: good };
    for (const over of [{}, { transactionDigest: HASH }, { qavviCapsuleReview: HASH }, { qavviCapsuleReview: HASH, transactionDigest: "ef".repeat(32) }]) {
      expect(() => signBridgeAuthorization({ ...fields, ...over }, authorizationKey)).toThrow("qavviVerdict");
    }
    expect(signBridgeAuthorization({ ...fields, qavviCapsuleReview: HASH, transactionDigest: HASH }, authorizationKey).fields.qavviVerdict).toEqual(good);
  });

  it("isn't accepted for another payment, with or without a receipt", () => {
    // Evidence and a verdict that agree with each other, for a policy that isn't the payment's.
    const wire = build();
    const txDigest = digestBridgeTransaction(wire).transactionDigest;
    const fields = { payTo: seller, amount: String(PRICE), asset: "SOL", resource: URL_A, nonce: "bm9uY2U=", expiresAt: "2030-01-01T00:00:00.000Z", transactionDigest: txDigest };
    const challenge = signBridgeAuthorization(fields, authorizationKey).hash;
    for (const [recipient, sender, transaction, valid] of [[seller, buyer.address, false, true], [thief, buyer.address, false, false], [seller, thief, true, false]] as const) {
      const evidence = fakeEvidence({ sender, recipient, lamports: String(PRICE), challenge });
      const verdict = qavviVerdict(evidence, txDigest);
      const authorization = signBridgeAuthorization({ ...fields, qavviCapsuleReview: qavviReviewDigest(evidence), qavviVerdict: verdict }, authorizationKey);
      const signed = build({ authorizationHash: authorization.hash });
      const found = verifyQavviReviewBinding({ evidence, authorization, ...(transaction && { transaction: signed }) });
      expect(found.valid).toBe(valid);
      if (!valid) expect(found.reason).toBe("verdict_mismatch");
    }
  });

  it("is reported if the facilitator leaves it out of the receipt", async () => {
    const own = options();
    const { receiptProblem } = await bridgeFetch(URL_A, undefined, { ...own, review: reviewed(), fetch: (async (input, init) => {
      const response = await own.fetch!(input, init);
      const header = response.headers.get("x-pq402-receipt");
      if (!header) return response;
      const rest = { ...decodeHeaderJson<SignedDeliveryReceipt>(header).fields };
      delete rest.qavviVerdict;
      const headers = new Headers(response.headers);
      headers.set("x-pq402-receipt", btoa(JSON.stringify(signDeliveryReceipt(rest, receiptKey))));
      return new Response(response.body, { headers });
    }) as typeof fetch });
    expect(receiptProblem).toBe("without the verdict of the review");
  });
});

describe("a transaction that isn't exactly the reviewed payment", () => {
  async function request(): Promise<BridgeReviewRequest> {
    let given!: BridgeReviewRequest;
    const own = options();
    await prepareBridgePayment(URL_A, await own.fetch!(URL_A), { ...own, review: (asked) => { given = asked; return { evidence: { challenge: asked.challenge } }; } });
    blockhash = given.recentBlockhash;
    return given;
  }

  it.each<[string, (wire: Uint8Array) => Uint8Array]>([
    ["with a tampered memo", (wire) => { wire[wire.length - 1]! ^= 1; return wire; }],
    ["with a second transfer", (wire) => withInstruction(wire, 3, [0, 1], transferData)],
    ["with another fee", (wire) => withInstruction(wire, 1, [], Uint8Array.of(3, 255, 255, 0, 0, 0, 0, 0, 0))],
  ])("never reaches Qavvi: one %s", async (_name, change) => {
    const given = await request();
    await expect(createQavviBridgeReview()({ ...given, transaction: change(given.transaction) })).rejects.toThrow("isn't exactly the payment");
    expect(qavvi.sol).not.toHaveBeenCalled();
    await expect(createQavviBridgeReview()(await request())).resolves.toMatchObject({ amount: String(PRICE) });
  });

  it("is refused by the review if the authorization names another one", async () => {
    const given = await request();
    await expect(createQavviBridgeReview()({ ...given, fields: { ...given.fields, transactionDigest: HASH } })).rejects.toThrow("another transaction");
  });

  it("is refused after the wallet signed, whatever the authorization says", async () => {
    // A payer who authorizes a transaction with something extra in it, and claims a review of the payment alone.
    const extra = withInstruction(build(), 3, [0, 1], transferData);
    const verdictFor = (wire: Uint8Array) => ({ verdictId: "1".repeat(64), policyHash: qavviPolicyHash({ ...terms, amount: String(PRICE) }), txDigest: digestBridgeTransaction(wire).transactionDigest, reviewedAt: "2026-12-26T12:00:00.000Z" });
    const check = (wire: Uint8Array, qavviVerdict = verdictFor(wire)) =>
      checkSignedBridgeTransaction(sign(wire), { ...terms, transactionDigest: digestBridgeTransaction(wire).transactionDigest, qavviCapsuleReview: HASH, qavviVerdict });
    expect(check(build())).toHaveProperty("digests");
    expect(check(withInstruction(build(), 1, [], Uint8Array.of(1, 0, 128, 0, 0)))).toEqual({ reason: "unexpected_transaction_contents" });
    expect(check(extra)).toEqual({ reason: "unexpected_transaction_contents" });
    expect(check(build(), { ...verdictFor(build()), policyHash: "0".repeat(64) })).toEqual({ reason: "qavvi_verdict_mismatch" });
  });

  it("isn't settled with a verdict for another payment, even if the payer signed it", async () => {
    const own = options();
    const prepared = await prepareBridgePayment(URL_A, await own.fetch!(URL_A), { ...own, review: reviewed() });
    const payload = prepared.payload.payload as { authorization: ReturnType<typeof signBridgeAuthorization>; transaction: string };
    const fields = { ...payload.authorization.fields, qavviVerdict: { ...payload.authorization.fields.qavviVerdict!, policyHash: "0".repeat(64) } };
    const authorization = signBridgeAuthorization(fields, authorizationKey);
    const wire = sign(buildBridgeTransaction({ ...terms, recentBlockhash: blockhash, authorizationHash: authorization.hash }));
    const transaction = await chain.rpc().call<string>("sendTransaction", [Buffer.from(wire).toString("base64"), { encoding: "base64" }]);
    const result = await facilitator.settle({ x402Version: 2, paymentRequirements: prepared.terms, paymentPayload: { ...prepared.payload, payload: { ...payload, authorization, transaction } as never } });
    expect(result).toMatchObject({ success: false, errorReason: "qavvi_verdict_mismatch" });
  });

  it("refuses a hook whose verdict is for another payment, before anything is signed", async () => {
    const signTransaction = vi.fn(buyer.signTransaction);
    const own = options({ wallet: { address: buyer.address, signTransaction } });
    await expect(bridgeFetch(URL_A, undefined, { ...own, review: async (asked) => {
      const { evidence, verdict } = (await reviewed()!(asked))!;
      return { evidence, verdict: { ...verdict!, policyHash: "0".repeat(64) } };
    } })).rejects.toThrow("another payment");
    expect(signTransaction).not.toHaveBeenCalled();
  });
});

describe("the guard for Edgenet payments", () => {
  const wallet = agentFromKeypair(deriveMlDsa44Keypair(fill(7)));
  const [first, second] = [31, 32].map((n) => base58Encode(findTypedSignerAddress(deriveMlDsa44Keypair(fill(n)).publicKey).address)) as [string, string];
  const rpc = { call: async () => base58Encode(fill(99)), getLatestBlockhash: async () => ({ blockhash: recentBlockhash, lastValidBlockHeight: 1 }) } as unknown as EdgenetRpc;
  const fee = agentFromKeypair(keypair);
  const edgenetExtra = { feePayer: base58Encode(fee.address), feePayerPublicKey: Buffer.from(fee.publicKey).toString("base64"), feePayerBump: fee.bump };
  let reviews: QavviEdgenetReview[];
  const guard = (maxLamports: bigint) => createQavviEdgenetGuard({ maxLamports, rpc, onReview: (review) => void reviews.push(review) });

  beforeEach(async () => {
    reviews = [];
    qavvi.requests = 0;
    qavvi.hardware = true;
    const { createSolanaWorker } = await vi.importActual<typeof import("@qavvi/capsules")>("@qavvi/capsules");
    qavvi.worker = await createSolanaWorker({ seed: fill(50), walletPolicy: true, attest: async () => new Uint8Array(64).fill(1) });
  });

  const pay = (beforeEdgenetSign: ReturnType<typeof guard>, over: object = {}, extra: object = {}) => {
    const requirements = {
      scheme: "exact", network: NETWORK_EDGENET_PQ, amount: "5000", asset: "SOL", payTo: first, maxTimeoutSeconds: 60, ...over,
      extra: { ...edgenetExtra, ...extra },
    };
    const required: PaymentRequired = { x402Version: 2, resource: { url: URL_A }, accepts: [requirements] };
    return createPaymentPayload({ required, requirements, keys: { agent: wallet }, rpc, beforeEdgenetSign });
  };

  it("lets an in-policy payment through after a real check by a Qavvi worker", async () => {
    const payload = await pay(guard(5_000n));
    expect(payload.payload.mode).toBe(NETWORK_EDGENET_PQ);
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({ amount: "5000", maxLamports: "5000", payer: base58Encode(wallet.address) });
    expect(reviews[0]!.reviewIds[0]).toMatch(/^[0-9a-f]{64}$/);
  });

  it("refuses an out-of-policy payment with the policy's own reason, and asks no server", async () => {
    const error = await pay(guard(4_999n)).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(QavviPolicyError);
    expect(error).toMatchObject({ code: "qavvi_policy_refused", reason: "Transfer exceeds the lamport limit.", amount: "5000", maxLamports: "4999" });
    expect([qavvi.requests, reviews.length]).toEqual([0, 0]);
  });

  it("counts the recipients of a split together", async () => {
    const shares = splitAmounts(5_000n, [{ payTo: first, bps: 5_000 }, { payTo: second, bps: 5_000 }]);
    const own = { scheme: SCHEME_EXACT_SPLIT, payTo: PAY_TO_SPLITS };
    await pay(guard(5_000n), own, { splits: shares });
    expect(reviews[0]!.reviewIds).toHaveLength(2);
    await expect(pay(guard(4_000n), own, { splits: shares })).rejects.toThrow("together");
  });

  it("fails closed: without the hardware's signature, without a worker, off Edgenet, or for another message", async () => {
    qavvi.hardware = false;
    await expect(pay(guard(5_000n))).rejects.toThrow("attestation failed");
    qavvi.hardware = true;
    qavvi.worker = { fingerprint: "0".repeat(64) };
    await expect(pay(guard(5_000n))).rejects.toThrow();
    let request!: Parameters<ReturnType<typeof guard>>[0];
    await pay(async (given) => { request = given; });
    await expect(guard(5_000n)({ ...request, network: NETWORK_LOCAL_SIM })).rejects.toThrow("only payments on");
    for (const change of [{ amount: "4000" }, { payTo: second }, { payer: second }, { recentBlockhash: base58Encode(fill(9)) }]) {
      await expect(guard(5_000n)({ ...request, ...change })).rejects.toThrow("isn't exactly the payment");
    }
    expect(reviews).toHaveLength(0);
    expect(() => guard(0n)).toThrow("above zero");
    expect(() => guard(NaN as unknown as bigint)).toThrow("above zero");
  });

  it("is asked by the fetch clients too, before anything is sent", async () => {
    const terms = { scheme: "exact", network: NETWORK_EDGENET_PQ, amount: "5000", asset: "SOL", payTo: first, maxTimeoutSeconds: 60, extra: edgenetExtra };
    const sent: unknown[] = [];
    const fetchImpl = (async (input, init) => {
      if (String(input).startsWith(URL_A) && init?.body) sent.push(init.body);
      return Response.json({}, { status: 402, headers: { "payment-required": encodeHeaderJson({ x402Version: 2, resource: { url: URL_A }, accepts: [terms] }) } });
    }) as typeof fetch;
    const refuse = vi.fn(async () => { throw new Error("not this one"); });
    await expect(pq402Fetch(URL_A, undefined, { keys: { agent: wallet }, rpc, fetch: fetchImpl, beforeEdgenetSign: refuse })).rejects.toThrow("not this one");
    expect(refuse).toHaveBeenCalledOnce();
    const agent = createPq402Fetch({ allowedOrigins: ["https://shop.test"], maxPerCall: 5_000n, budget: 5_000n, signer: wallet, api: API, beforeEdgenetSign: refuse, fetch: (async (input, init) => {
      const path = String(input).replace(API, "");
      if (path === "/status") return Response.json(await facilitator.getStatus());
      return fetchImpl(input, init);
    }) as typeof fetch });
    await expect(agent(URL_A)).rejects.toMatchObject({ code: "payment_not_made", paid: "no" });
    expect(sent).toEqual([]);
  });

  it("doesn't sign with a review that expired while onReview waited", async () => {
    const slow = createQavviEdgenetGuard({ maxLamports: 5_000n, rpc, onReview: (review) => void vi.spyOn(Date, "now").mockReturnValue(review.expiresAt + 1) });
    await expect(pay(slow).finally(() => vi.restoreAllMocks())).rejects.toThrow("expired");
  });

  it("pins the worker that @qavvi/capsules pins", () => {
    const own = readFileSync(new URL("../src/qavvi/edgenet.ts", import.meta.url), "utf8");
    const folder = new URL("../node_modules/@qavvi/capsules/", import.meta.url);
    const pin = /workerPin =\s*"([0-9a-f]{64})"/.exec(readFileSync(new URL("src/capsules/payment-trust.js", folder), "utf8"))![1]!;
    expect(own).toContain(pin);
    const file = readdirSync(new URL("docs/tdx/", folder)).find((name) => name.includes(pin))!;
    for (const [name, value] of Object.entries(JSON.parse(readFileSync(new URL(`docs/tdx/${file}`, folder), "utf8")) as Record<string, string>)) {
      expect(own).toContain(/^0+$/.test(value) ? `${name}: "0".repeat(96)` : `${name}: "${value}"`);
    }
  });
});
