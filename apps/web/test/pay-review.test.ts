import { fileURLToPath } from "node:url";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createViteServer } from "vitest/node";
import {
  base58Encode, buildBridgeTransaction, bytesToBase64, checkQavviVerdict, digestBridgeTransaction, inspectBridgeTransaction, qavviPolicyHash, signBridgeAuthorization, USDC_MINT, verifyCheckoutReceipt, verifyQavviReviewBinding,
  type SignedBridgeAuthorization,
} from "@pq402xyz/sdk";
import { createPq402Tool } from "@pq402xyz/sdk/agents";
import { createQavviBridgeReview } from "@pq402xyz/sdk/qavvi";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mainnetSteps, prepareMainnet, submit, type ReviewOption, type ReviewShown, type Shown } from "../src/lib/pay-client-flow";
import { payKeys } from "../src/lib/pay-store";
import { authorizationKey, buyer, call, fastTimers, MAINNET, newLink, ORIGIN, partner, payWith, receiptKey, resetWorld, send, shop, signMainnet, stubRedis, third, world } from "./pay-helpers";

vi.mock("../src/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
vi.mock("@/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
/** Only the calls that ask Qavvi's server are replaced. PQ402's own checks, signatures and routes are real. */
const qavvi = vi.hoisted(() => ({ sol: vi.fn(), usdc: vi.fn() }));
vi.mock("@qavvi/capsules/payment", () => ({ reviewMainnetPayment: qavvi.sol }));
vi.mock("@qavvi/capsules/usdc", async (original) => ({ ...(await original<object>()), reviewMainnetUsdcPayment: qavvi.usdc }));

/** Every webhook that would leave the server. */
const posted: string[] = [];
vi.mock("../src/lib/ssrf", async (original) => ({
  ...(await original<typeof import("../src/lib/ssrf")>()),
  postPublic: async (_url: string, _headers: object, body: string) => { posted.push(body); return { status: 200, latencyMs: 1, problem: null }; },
}));

type Asked = { message: string | Uint8Array; sender: string; recipient: string; lamports?: string; amount?: string; challenge: string };
const splits = [{ payTo: shop, bps: 7_000 }, { payTo: partner, bps: 3_000 }];
let blockhash = "";
let calls: string[] = [];
const signTransaction = vi.fn(async (wire: Uint8Array) => { calls.push("sign"); return buyer.signTransaction(wire) as Uint8Array; });
const wallet = { name: "Test Wallet", address: buyer.address, signTransaction };

function answer({ sender, recipient, lamports, amount, challenge }: Asked) {
  calls.push("review");
  const terms = { genesisHash: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d", sender, recipient };
  const issuedAt = Date.parse("2026-12-26T12:00:00.000Z");
  return {
    review: {
      version: "qavvi-private-solana-review-v1", challenge, capsule: { evidence: { receipt: { id: "1d".repeat(32), issuedAt, expiresAt: issuedAt + 90_000 } } },
      policy: lamports === undefined ? { ...terms, kind: "spl-transfer", mint: USDC_MINT, decimals: 6, maxAmount: amount } : { ...terms, maxLamports: lamports },
    },
    transfer: { sender, recipient, lamports, amount, recentBlockhash: blockhash, format: "v0", mint: USDC_MINT }, workerPin: "pin", expiresAt: Date.now() + 60_000,
  };
}

beforeEach(() => {
  resetWorld();
  posted.length = 0;
  calls = [];
  signTransaction.mockClear();
  qavvi.sol.mockReset().mockImplementation(async (asked: Asked) => answer(asked));
  qavvi.usdc.mockReset().mockImplementation(async (asked: Asked) => answer(asked));
  // The page asks its own API, which answers here through the real routes.
  vi.stubGlobal("window", { location: { origin: ORIGIN, hostname: "localhost" } });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const path = String(url).replace(ORIGIN, "").replace("/api/v1", "");
    if (path === "/status") return Response.json(await world.facilitator.getStatus());
    const response = await send((init?.method ?? "GET") as "GET" | "POST", path, init?.body as string | undefined, init?.headers);
    if (response.status === 402) blockhash = ((await response.clone().json()) as { accepts: Array<{ extra: { recentBlockhash: string } }> }).accepts[0]?.extra.recentBlockhash ?? "";
    return response;
  });
});

const shownOf = (change: Partial<Shown> = {}): Shown => ({ total: "2000000", payTo: shop, splits: null, ...change });
async function pay(id: string, review: ReviewOption | null, shown = shownOf()) {
  const steps: string[] = [];
  const sent = await prepareMainnet(id, {}, shown, wallet, review, (step) => { steps.push(step); calls.push(step); });
  return { sent, steps, paid: await submit(id, sent) };
}

describe("the offer that the wallet pays", () => {
  it("is the one that the page checked, whatever else the answer offers", async () => {
    const { id } = await newLink(MAINNET);
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const response = await real(url, init);
      if (response.status !== 402) return response;
      const body = (await response.json()) as { accepts: object[] };
      // The SDK refuses a list with such a price, so this payment works only if it never gets the second offer.
      return Response.json({ ...body, accepts: [...body.accepts, { ...body.accepts[0]!, payTo: third, amount: "1.5" }] }, { status: 402 });
    });
    const { sent } = await pay(id, null);
    expect(sent.payment.terms).toMatchObject({ payTo: shop, amount: "2000000" });
    expect(signTransaction).toHaveBeenCalledTimes(1);
  });
});

describe("the buyer's review toggle", () => {
  it("is off by default, and nothing is asked of Qavvi then", async () => {
    const { id } = await newLink(MAINNET);
    const { steps, paid, sent } = await pay(id, null);
    expect([...steps, "settle"]).toEqual(mainnetSteps(false));
    expect(qavvi.sol).not.toHaveBeenCalled();
    expect(sent.review).toBeUndefined();
    for (const name of ["qavviVerdict", "qavviCapsuleReview"]) expect(paid.receipt.receipt.fields).not.toHaveProperty(name);
  });

  it.each([["SOL", null, 1], ["USDC", null, 1], ["SOL", splits, 2], ["USDC", splits, 2]] as const)("runs the review before the wallet signs %s (splits: %j)", async (asset, shares, reviews) => {
    const { id } = await newLink({ ...MAINNET, asset, ...(shares && { splits: shares }), webhookUrl: "https://shop.example.com/hook" });
    const seen: ReviewShown[] = [];
    const { steps, paid, sent } = await pay(id, { required: false, onReview: (one) => { expect(signTransaction).not.toHaveBeenCalled(); seen.push(one); } }, shownOf({ splits: shares && [...shares] }));
    expect([...steps, "settle"]).toEqual(mainnetSteps(true));
    expect(calls).toEqual(["order", "review", ...Array(reviews).fill("review"), "sign", "sign"]);
    // What the page shows is about the bytes that the wallet got, and every instruction is there.
    const inspected = inspectBridgeTransaction(signTransaction.mock.calls[0]![0]);
    expect(seen).toEqual([{ verdict: expect.objectContaining({ txDigest: inspected.transactionDigest }) as object, transactionDigest: inspected.transactionDigest, instructions: inspected.instructions }]);
    expect(seen[0]!.instructions.map(({ type }) => type)).toEqual(["compute-unit-limit", "compute-unit-price", ...Array(reviews).fill("transfer"), "memo"]);
    // The receipt carries the verdict, and all of it can be checked offline.
    const { receipt, order } = paid.receipt;
    expect(receipt.fields.qavviVerdict).toEqual(seen[0]!.verdict);
    expect(JSON.parse(posted[0]!)).toMatchObject({ qavviVerdict: seen[0]!.verdict, recipient: shop, amount: receipt.fields.amount, asset });
    expect(checkQavviVerdict(receipt.fields)).toBeNull();
    expect(verifyCheckoutReceipt({ order, receipt }, receiptKey.publicKey)).toEqual({ valid: true });
    expect(verifyQavviReviewBinding({ ...sent.review!, receipt, receiptKey: receiptKey.publicKey })).toMatchObject({ valid: true, challengeChecked: true });
  });

  it.each([
    ["Qavvi can't be reached", () => qavvi.sol.mockRejectedValue(new Error("offline"))],
    ["Qavvi reviews another recipient", () => qavvi.sol.mockImplementation(async (asked: Asked) => { const one = answer(asked); return { ...one, transfer: { ...one.transfer, recipient: third } }; })],
    ["the review enforced another limit", () => qavvi.sol.mockImplementation(async (asked: Asked) => { const one = answer(asked); return { ...one, review: { ...one.review, policy: { ...one.review.policy, maxLamports: "9000000" } } }; })],
  ])("signs and sends nothing if %s", async (_name, arrange) => {
    const { id } = await newLink(MAINNET);
    arrange();
    const onReview = vi.fn();
    await expect(pay(id, { required: false, onReview })).rejects.toMatchObject({ code: "review_failed", charged: false, message: expect.stringContaining("turn the review off") as string });
    await expect(pay(id, { required: true, onReview })).rejects.toMatchObject({ code: "review_failed", message: expect.stringContaining("seller requires it") as string });
    expect(onReview).not.toHaveBeenCalled();
    expect(signTransaction).not.toHaveBeenCalled();
    expect(world.mainnet.sent).toEqual([]);
  });

  it("is a labeled checkbox that is unchecked, and can't be used in the preview or where the seller requires it", async () => {
    vi.unstubAllGlobals();
    // The project's own setup for tests leaves JSX as it is, so the component is loaded by a server that compiles it.
    const server = await createViteServer({ configFile: false, logLevel: "error", appType: "custom", server: { middlewareMode: true, ws: false }, optimizeDeps: { noDiscovery: true }, oxc: { jsx: { runtime: "automatic" } }, resolve: { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } } });
    const { Checkout } = (await server.ssrLoadModule("@/components/pay/Checkout").finally(() => server.close())) as { Checkout: ComponentType<Record<string, unknown>> };
    const { link } = await newLink(MAINNET);
    const input = (props: object) => /<input type="checkbox"[^>]*>/.exec(renderToStaticMarkup(createElement(Checkout, { checkout: link, ...props })))?.[0];
    expect(input({})).not.toMatch(/checked|disabled/);
    expect(input({ preview: true })).toContain("disabled");
    expect(input({ checkout: { ...link, requireQavviCapsule: true } })).toMatch(/disabled.*checked|checked.*disabled/);
    expect(input({ checkout: (await newLink()).link })).toBeUndefined();
  });
});

describe("the server and a reviewed payment", () => {
  /** The real hook of the page's own bundle, with the stand-in server. */
  const review = async () => (await import("@pq402xyz/sdk/qavvi")).createQavviBridgeReview();
  type Inner = { authorization: SignedBridgeAuthorization; signedTransaction: string; transaction: string };
  async function signed(id: string) {
    const hook = await review();
    const payment = await signMainnet(id, {}, { review: (request) => { blockhash = request.recentBlockhash; return hook(request); } });
    return { payment, inner: payment.paymentPayload.payload as unknown as Inner };
  }
  const offer = (id: string, { payment, inner }: Awaited<ReturnType<typeof signed>>, wire: Uint8Array, authorization = inner.authorization) => {
    const own = buyer.signTransaction(wire) as Uint8Array;
    return payWith(id, { ...payment, paymentPayload: { ...payment.paymentPayload, payload: { ...inner, authorization, signedTransaction: bytesToBase64(own), transaction: base58Encode(own.subarray(1, 65)) } as never } });
  };

  it("refuses a tampered memo or fee, and an added instruction, before anything is sent", async () => {
    const { id } = await newLink({ ...MAINNET, requireQavviCapsule: true });
    const one = await signed(id);
    const { fields, hash } = one.inner.authorization;
    const build = (change: object) => buildBridgeTransaction({ payer: buyer.address, payTo: shop, asset: "SOL", amount: 2_000_000n, authorizationHash: hash, recentBlockhash: blockhash, ...change });
    expect(digestBridgeTransaction(build({})).transactionDigest).toBe(fields.transactionDigest);
    expect((await offer(id, one, build({ authorizationHash: "ab".repeat(32) }))).charged).toBe(false);
    expect(await offer(id, one, build({ computeUnitPrice: 9_000_000n }))).toMatchObject({ status: 402, error: "transaction_digest_mismatch", charged: false });
    const wire = build({}), keys = wire[68]!, count = 69 + 32 * keys + 32;
    const longer = Uint8Array.from([...wire.subarray(0, count), wire[count]! + 1, ...wire.subarray(count + 1), keys - 1, 0, 5, 1, 0, 128, 0, 0]);
    expect(await offer(id, one, longer)).toMatchObject({ status: 402, error: "transaction_digest_mismatch", charged: false });
    // Even if the payer authorizes the longer one: the verdict is for the payment alone.
    const { transactionDigest } = digestBridgeTransaction(longer);
    const both = signBridgeAuthorization({ ...fields, transactionDigest, qavviVerdict: { ...fields.qavviVerdict!, txDigest: transactionDigest } }, authorizationKey);
    const memo = new TextEncoder().encode(both.hash), at = Buffer.from(longer).indexOf("pq402:") + 6;
    longer.set(memo, at);
    expect(await offer(id, one, longer, both)).toMatchObject({ status: 402, error: "unexpected_transaction_contents", charged: false });
    expect(world.mainnet.sent).toEqual([]);
    expect(await payWith(id, one.payment)).toMatchObject({ status: 200, receipt: { fields: { qavviVerdict: fields.qavviVerdict } } });
  });

  it("refuses a verdict for other terms", async () => {
    const { id } = await newLink(MAINNET);
    const one = await signed(id);
    const { fields } = one.inner.authorization;
    const policyHash = qavviPolicyHash({ ...fields, payer: buyer.address, amount: "1" });
    const authorization = signBridgeAuthorization({ ...fields, qavviVerdict: { ...fields.qavviVerdict!, policyHash } }, authorizationKey);
    const wire = buildBridgeTransaction({ payer: buyer.address, payTo: shop, asset: "SOL", amount: 2_000_000n, authorizationHash: authorization.hash, recentBlockhash: blockhash });
    expect(await offer(id, one, wire, authorization)).toMatchObject({ status: 402, error: "qavvi_verdict_mismatch", charged: false });
    expect(world.mainnet.sent).toEqual([]);
  });

  it("still takes a review without a verdict, as SDK 0.8.0 sends it", async () => {
    const { id } = await newLink({ ...MAINNET, requireQavviCapsule: true });
    const paid = await payWith(id, await signMainnet(id, {}, { review: ({ challenge }) => ({ evidence: { challenge } }) }));
    expect(paid.status).toBe(200);
    expect(paid.receipt.fields).toHaveProperty("qavviCapsuleReview");
    expect(paid.receipt.fields).not.toHaveProperty("qavviVerdict");
  });

  it("records the verdict of a payment that settles later, and reads records without one", async () => {
    const redis = stubRedis();
    const { id } = await newLink(MAINNET);
    const { payment, inner } = await signed(id);
    world.mainnet.onSend = (_, land) => { land({ level: "confirmed" }); throw new Error("lost"); };
    fastTimers();
    const waiting = await payWith(id, { ...payment });
    expect(waiting).toMatchObject({ charged: "unknown" });
    const key = payKeys.attempt(payment.transaction);
    expect(JSON.parse(redis.data.get(key)!)).toMatchObject({ state: "sent", verdict: inner.authorization.fields.qavviVerdict });
    world.mainnet.land(payment.wire);
    expect((await payWith(id, payment)).receipt.fields.qavviVerdict).toEqual(inner.authorization.fields.qavviVerdict);
  });

  it("lets a seller require it together with splits", async () => {
    const { id, link } = await newLink({ ...MAINNET, splits, requireQavviCapsule: true });
    expect(link.requireQavviCapsule).toBe(true);
    expect(await payWith(id, await signMainnet(id))).toMatchObject({ status: 403, error: "qavvi_review_required", charged: false });
    expect((await payWith(id, (await signed(id)).payment)).status).toBe(200);
    expect((await call("GET", `/pay/links/${id}`)).status).toBe(200);
  });

  it.each([["split", splits], ["ordinary", undefined]])("an agent tool signs nothing for a checkout with one %s price that requires it", async (_name, shares) => {
    const tool = (review?: ReturnType<typeof createQavviBridgeReview>) => createPq402Tool({
      allowedOrigins: [ORIGIN], maxPerCall: 1n, budget: 1n, fetch: (url, init) => fetch(String(url), init),
      mainnet: { wallet, authorizationKey, api: `${ORIGIN}/api/v1`, maxPerCall: { lamports: 2_000_000n }, budget: { lamports: 9_000_000n }, ...(review && { review }) },
    });
    const buy = async (change: object, one = tool()) => {
      const { id } = await newLink({ ...MAINNET, ...(shares && { splits: shares }), ...change });
      const result = await one.execute({ url: `${ORIGIN}/api/v1/pay/${id}`, method: "GET" });
      return { ...result, reserved: one.budget()[1]!.reserved };
    };
    expect(await buy({ requireQavviCapsule: true })).toMatchObject({ error: { code: "checkout_needs_more" }, payment: null, reserved: "0" });
    expect(signTransaction).not.toHaveBeenCalled();
    expect(await buy({})).toMatchObject({ ok: true, payment: { paid: "yes" }, reserved: "2000000" });
    // An agent that has a review can pay the final terms. Without splits, the checkout doesn't show it any.
    const reviewed = await buy({ requireQavviCapsule: true }, tool(createQavviBridgeReview()));
    expect(reviewed).toMatchObject(shares ? { ok: true, payment: { paid: "yes" } } : { error: { code: "checkout_needs_more" }, reserved: "0" });
  });
});
