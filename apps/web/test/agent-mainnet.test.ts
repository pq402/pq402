import {
  bridgeFetch, bytesToBase64, decodeHeaderJson, NETWORK_MAINNET_BRIDGE, orderDigest, prepareBridgePayment, recoverReceipt, signBridgeAuthorization, usdcAccount, verifyCheckoutReceipt,
  type BridgePaymentOptions, type CheckoutOrder, type PaymentPayload, type PaymentRequired, type PreparedBridgePayment, type SignedBridgeAuthorization, type SignedDeliveryReceipt,
} from "@pq402xyz/sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAINNET_TOOLS } from "../src/lib/agent-chat-rules";
import { forgetAvailability } from "../src/lib/agent-mainnet";
import type { Exposure } from "../src/lib/exposure";
import { Unavailable } from "../src/lib/paid";
import { forgetRecipients } from "../src/lib/pay-chain";
import { forgetBlockhash } from "../src/lib/pay-checkout";
import { payKeys } from "../src/lib/pay-store";
import { sweep } from "../src/lib/pay-settle";
import { resetRateLimiters } from "../src/lib/rate-limit";
import { authorizationKey, buyer, facilitatorAddress, fastTimers, ORIGIN, otherBuyer, partner, receiptKey, refuseSend, resetWorld, shop, stubRedis, world, type FakeRedis } from "./pay-helpers";

const lookups = vi.hoisted(() => ({ audits: [] as string[], snapshots: 0, fail: null as null | (() => never) }));
vi.mock("../src/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
vi.mock("@/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
vi.mock("../src/lib/check-lookup", () => ({
  lookupExposure: async (address: string): Promise<Exposure> => {
    lookups.fail?.();
    lookups.audits.push(address);
    return { address, verdict: "exposed", checkedAt: new Date().toISOString(), chain: { lamports: lookups.audits.length, kind: "wallet", history: { transactions: 3, capped: false, signed: true, read: 3, oldestAt: null, newestAt: null } } };
  },
}));
vi.mock("../src/lib/paid-snapshot", () => ({ snapshot: async () => { lookups.fail?.(); lookups.snapshots += 1; return { readAt: "2026-12-28T00:00:00.000Z", reading: lookups.snapshots }; } }));

const routes = { audit: await import("../src/app/api/v1/paid/mainnet/quantum-audit/route"), snapshot: await import("../src/app/api/v1/paid/mainnet/solana-snapshot/route") };
const AUDIT = `${ORIGIN}${MAINNET_TOOLS.check_wallet.path}`, SNAPSHOT = `${ORIGIN}${MAINNET_TOOLS.read_solana.path}`;
const target = partner;
const auditUrl = (address = target) => `${AUDIT}?address=${address}`;

type Body = Record<string, unknown> & { status: number; error?: string; charged?: unknown };
const visit = async (url: string, init?: RequestInit): Promise<Response> => {
  const request = new Request(url, init);
  const route = new URL(url).pathname.endsWith("quantum-audit") ? routes.audit : routes.snapshot;
  return (request.method === "GET" ? route.GET : route.POST)(request);
};
const read = async (response: Response): Promise<Body> => ({ ...((await response.json()) as object), status: response.status });
const status = async () => read(await visit(`${AUDIT}?status`));
/** What a buyer's browser can reach. There is no RPC server in it. */
const browser = (async (url: string | URL, init?: RequestInit) =>
  String(url).endsWith("/status") ? Response.json({ receiptPublicKey: bytesToBase64(receiptKey.publicKey), modes: [NETWORK_MAINNET_BRIDGE], replayProtection: { ready: true } }) : visit(String(url), init)) as typeof fetch;

const limits = { USDC: { maxUsdc: 10n ** 12n }, SOL: { maxLamports: 10n ** 12n } };
const optionsFor = (asset: "USDC" | "SOL", more: Partial<BridgePaymentOptions> = {}): BridgePaymentOptions => ({ wallet: buyer, authorizationKey, fetch: browser, ...limits[asset], ...more });
const sign = async (url = auditUrl(), asset: "USDC" | "SOL" = "USDC", more: Partial<BridgePaymentOptions> = {}) => prepareBridgePayment(url, await visit(url), optionsFor(asset, more));
const bodyOf = (payment: PreparedBridgePayment) => JSON.stringify({ orderDigest: payment.terms.extra!.orderDigest, paymentPayload: payment.payload });
const pay = async (payment: PreparedBridgePayment, url = payment.url) => read(await visit(url, { method: "POST", body: bodyOf(payment) }));
const bridge = (payment: PreparedBridgePayment) => payment.payload.payload as unknown as { authorization: SignedBridgeAuthorization; transaction: string; signedTransaction?: string };
const change = (payment: PreparedBridgePayment, payload: object): PreparedBridgePayment => ({ ...payment, payload: { ...payment.payload, payload: { ...payment.payload.payload, ...payload } as PaymentPayload["payload"] } });

let redis: FakeRedis;
const attempts = () => [...redis.data].filter(([key]) => key.startsWith("pq402:pay:attempt:")).map(([, text]) => (JSON.parse(text) as { state: string }).state);
const nothingHappened = () => { expect(world.mainnet.sent).toEqual([]); expect(attempts()).toEqual([]); };
beforeEach(() => {
  resetWorld();
  redis = stubRedis();
  vi.stubEnv("PQ402_AGENT_PAY_TO", shop);
  forgetAvailability();
  Object.assign(lookups, { audits: [], snapshots: 0, fail: null });
});

describe("the terms", () => {
  it("offer SOL and USDC at the fixed prices, for exactly this URL", async () => {
    for (const [url, name] of [[auditUrl(), "check_wallet"], [SNAPSHOT, "read_solana"]] as const) {
      const response = await visit(url);
      expect(response.status).toBe(402);
      const required = (await response.clone().json()) as PaymentRequired;
      expect(decodeHeaderJson(response.headers.get("PAYMENT-REQUIRED")!)).toEqual(required);
      expect(required.resource!.url).toBe(url);
      expect(required.accepts.map(({ asset, amount, payTo, network, extra }) => ({ asset, amount, payTo, network, submit: extra!.submit }))).toEqual(
        (["SOL", "USDC"] as const).map((asset) => ({ asset, amount: String(MAINNET_TOOLS[name].price[asset]), payTo: shop, network: NETWORK_MAINNET_BRIDGE, submit: "server" })),
      );
      for (const { extra } of required.accepts) expect(orderDigest(extra!.order as CheckoutOrder)).toBe(extra!.orderDigest);
    }
    expect(lookups).toMatchObject({ audits: [], snapshots: 0 });
  });
  it.each([
    ["", "address_required"], ["?address=nope", "invalid_address"], [`?address=%20${target}`, "invalid_address"], [`?address=${target}&x=1`, "unknown_field"], [`?address=${target}&address=${shop}`, "unknown_field"],
  ])("refuses the query %j before asking for money", async (query, error) => {
    expect(await read(await visit(AUDIT + query))).toMatchObject({ status: 400, error, charged: false });
  });
  it("refuses parameters of the snapshot and fields that it doesn't know", async () => {
    expect(await read(await visit(`${SNAPSHOT}?x=1`))).toMatchObject({ status: 400, error: "unknown_field" });
    expect(await read(await visit(SNAPSHOT, { method: "POST", body: '{"address":"x"}' }))).toMatchObject({ status: 400, error: "unknown_field" });
  });
});

describe("a payment", () => {
  it.each([[auditUrl(), "USDC"], [auditUrl(), "SOL"], [SNAPSHOT, "USDC"], [SNAPSHOT, "SOL"]] as const)("buys %s with %s through the SDK, without an RPC server", async (url, asset) => {
    const result = await bridgeFetch(url, undefined, optionsFor(asset));
    expect(result.response.status).toBe(200);
    expect(result.receiptProblem).toBeNull();
    const name = url === SNAPSHOT ? "read_solana" : "check_wallet";
    const body = await read(result.response);
    expect(body).toMatchObject({ ok: true, endpoint: url === SNAPSHOT ? "solana-snapshot" : "quantum-audit", network: NETWORK_MAINNET_BRIDGE, transaction: result.payment!.transaction, repeated: false });
    expect(body.result).toMatchObject(url === SNAPSHOT ? { reading: 1 } : { address: target, exposure: { status: "exposed" } });
    expect(result.receipt!.fields).toMatchObject({ resource: url, asset, amount: String(MAINNET_TOOLS[name].price[asset]), payTo: shop, payer: buyer.address });
    expect(verifyCheckoutReceipt({ order: body.order as CheckoutOrder, receipt: result.receipt as SignedDeliveryReceipt }, receiptKey.publicKey).valid).toBe(true);
    expect(world.mainnet.sent).toEqual([result.payment!.transaction]);
  });

  it("makes the data and writes it down before the transfer is sent", async () => {
    const payment = await sign();
    let before: unknown;
    world.mainnet.onSend = (id, land) => { before = [lookups.audits.length, attempts(), redis.data.has(`pq402:agent:mainnet-result:${id}`)]; land(); };
    expect((await pay(payment)).status).toBe(200);
    expect(before).toEqual([1, ["sent"], true]);
  });

  it.each([
    ["amount", { amount: "19999" }, "amount_mismatch"], ["recipient", { payTo: partner }, "pay_to_mismatch"], ["asset", { asset: "SOL" }, null], ["unknown asset", { asset: "BONK" }, "asset_mismatch"],
    ["URL", { resource: SNAPSHOT }, "resource_mismatch"], ["address", { resource: auditUrl(shop) }, "resource_mismatch"], ["order", { order: "0".repeat(64) }, "order_mismatch"], ["expiry", { expiresAt: new Date(0).toISOString() }, "authorization_expired"],
  ])("is refused when the authorization names another %s", async (_, fields, error) => {
    const payment = await sign();
    const { authorization } = bridge(payment);
    const answer = await pay(change(payment, { authorization: signBridgeAuthorization({ ...authorization.fields, ...fields }, authorizationKey) }));
    expect(answer).toMatchObject({ status: 402, charged: false, ...(error && { error }) });
    nothingHappened();
    expect([lookups.audits, world.mainnet.simulations]).toEqual([[], 0]);
  });
  it.each(["SOL", "USDC"] as const)("in %s is refused when the signed transfer has another amount, recipient or asset", async (asset) => {
    const payment = await sign(auditUrl(), asset);
    const required = (await (await visit(auditUrl())).json()) as PaymentRequired;
    const offer = required.accepts.find((one) => one.asset === asset)!;
    const { order: _order, orderDigest: _digest, ...extra } = offer.extra!; void _order; void _digest;
    for (const terms of [{ amount: "1" }, { payTo: partner }, { asset: asset === "SOL" ? "USDC" : "SOL" }]) {
      // Signed for terms that this server never gave.
      const other = bridge(await prepareBridgePayment(auditUrl(), Response.json({ ...required, accepts: [{ ...offer, extra, ...terms }] }, { status: 402 }), { ...optionsFor("USDC"), ...limits.SOL, ...limits.USDC }));
      const { orderDigest: _named, ...withoutOrder } = payment.terms.extra!; void _named;
      expect(await pay({ ...change(payment, other), terms: { ...payment.terms, extra: withoutOrder } })).toMatchObject({ status: 402, charged: false });
      // The right authorization with that transfer.
      expect(await pay(change(payment, { transaction: other.transaction, signedTransaction: other.signedTransaction }))).toMatchObject({ status: 402, charged: false });
    }
    nothingHappened();
    expect(lookups.audits).toEqual([]);
  });
  it("is refused when any byte of the signed transaction was changed", async () => {
    const payment = await sign();
    for (const at of [1, 70, payment.signedTransaction.length - 1]) {
      const wire = payment.signedTransaction.slice();
      wire[at]! ^= 1;
      const answer = await pay(change(payment, { signedTransaction: bytesToBase64(wire) }));
      expect([answer.status, answer.charged], String(at)).toEqual([402, false]);
    }
    nothingHappened();
    expect(lookups.audits).toEqual([]);
  });
  it("is refused at another URL than the one that was signed", async () => {
    const payment = await sign();
    for (const url of [SNAPSHOT, auditUrl(shop)]) expect((await pay(payment, url)).status).toBe(402);
    nothingHappened();
  });

  it.each([
    ["insufficient_funds", { InstructionError: [2, { Custom: 1 }] }], ["insufficient_funds", "AccountNotFound"], ["insufficient_funds", { InsufficientFundsForRent: { account_index: 0 } }],
    ["blockhash_not_found", "BlockhashNotFound"], ["transaction_refused", { InstructionError: [2, "InvalidAccountData"] }],
  ])("costs no lookup when it couldn't go through: %s", async (error, err) => {
    const payment = await sign();
    world.mainnet.simulated = err;
    expect(await pay(payment)).toMatchObject({ status: 402, error, charged: false });
    nothingHappened();
    expect(lookups.audits).toEqual([]);
  });
  it("isn't sent when it can't be simulated", async () => {
    const payment = await sign();
    world.mainnet.down = (method) => method === "simulateTransaction";
    expect(await pay(payment)).toMatchObject({ status: 503, error: "mainnet_unavailable", charged: false });
    nothingHappened();
    expect(lookups.audits).toEqual([]);
  });
  it("isn't sent when the lookup fails, then or later", async () => {
    const payment = await sign();
    lookups.fail = () => { throw new Error("https://rpc.example/?key=secret"); };
    const answer = await pay(payment);
    expect(answer).toMatchObject({ status: 503, error: "mainnet_unavailable", charged: false });
    expect(JSON.stringify(answer)).not.toContain("secret");
    nothingHappened();
    lookups.fail = null;
    // The answer said that nothing was paid, so that stays true.
    expect(await pay(payment)).toMatchObject({ status: 402, error: "payment_refused", charged: false });
    nothingHappened();
    expect((await pay(await sign())).status).toBe(200);
    expect(world.mainnet.sent).toHaveLength(1);
  });
  it("doesn't count junk towards the total that all buyers share", async () => {
    const junk = await sign(SNAPSHOT, "SOL"), wire = junk.signedTransaction.slice();
    wire[70]! ^= 1;
    const total = () => [...redis.data.keys()].filter((key) => key.includes("agent-mainnet:"));
    for (let i = 0; i < 10; i += 1) expect((await pay(change(junk, { signedTransaction: bytesToBase64(wire) }))).status).toBe(402);
    expect(total()).toEqual([]);
    // Signed correctly by a wallet without money: it counts for that visitor only.
    world.mainnet.simulated = "AccountNotFound";
    for (let i = 0; i < 3; i += 1) expect((await pay(await sign(SNAPSHOT, "SOL"))).status).toBe(402);
    expect(total()).toHaveLength(1);
    expect(total()[0]).not.toContain("agent-mainnet:all");
    world.mainnet.simulated = null;
    expect((await pay(await sign(SNAPSHOT, "SOL"))).status).toBe(200);
    expect(total().some((key) => key.includes("agent-mainnet:all"))).toBe(true);
  });
  it("is refused with a priority fee above 0.001 SOL, and sent with exactly that", async () => {
    // 100,000 compute units, so 10,000,000 millionths of a lamport for each make 1,000,000 lamports.
    const withFee = (computeUnitPrice: bigint) => sign(SNAPSHOT, "SOL", { computeUnitPrice });
    expect(await pay(await withFee(10_000_001n))).toMatchObject({ status: 402, error: "priority_fee_too_high", charged: false });
    nothingHappened();
    expect((await pay(await withFee(10_000_000n))).status).toBe(200);
  });
  it("isn't sent once its blockhash has expired", async () => {
    const payment = await sign();
    world.mainnet.height += 200;
    expect(await pay(payment)).toMatchObject({ status: 409, error: "payment_expired", charged: false });
    nothingHappened();
  });
  it("isn't sent when it can't be written down", async () => {
    const payment = await sign();
    redis.fail = ([name]) => name === "EVAL";
    expect(await pay(payment)).toMatchObject({ status: 503, charged: "unknown" });
    expect(world.mainnet.sent).toEqual([]);
  });
  it("is taken 20 times a minute from one visitor, counted in the shared store", async () => {
    // Waiting for finality takes no time here, and all of this is in one minute.
    fastTimers();
    const now = Math.floor(Date.now() / 60_000) * 60_000;
    vi.spyOn(Date, "now").mockReturnValue(now);
    for (let i = 0; i < 20; i += 1) expect((await pay(await sign(SNAPSHOT))).status).toBe(200);
    // Another server has none of this in its memory.
    resetRateLimiters();
    const payment = await sign(SNAPSHOT);
    const simulations = world.mainnet.simulations;
    expect(await pay(payment)).toMatchObject({ status: 429, error: "rate_limited", charged: "unknown" });
    expect([world.mainnet.simulations, world.mainnet.sent.length]).toEqual([simulations, 20]);
    vi.spyOn(Date, "now").mockReturnValue(now + 61_000);
    expect((await pay(payment)).status).toBe(200);
  });
});

describe("the same payment again", () => {
  it("has its receipt, but not the data, from the recovery route", async () => {
    const { POST } = await import("../src/app/api/v1/settle/recover/route");
    for (const asset of ["SOL", "USDC"] as const) {
      const payment = await sign(auditUrl(), asset);
      const recover = () => recoverReceipt(payment, { fetch: (async (_url, init) => POST(new Request(`${ORIGIN}/api/v1/settle/recover`, init))) as typeof fetch });
      expect(await recover()).toMatchObject({ receipt: null, reason: "receipt_not_found" });
      const first = await pay(payment);
      expect(await recover()).toEqual({ receipt: first.receipt, reissued: false, reason: null });
      expect(world.mainnet.sent.filter((id) => id === payment.transaction)).toHaveLength(1);
    }
  });
  it("gets the same data and receipt, and nothing is sent or looked up", async () => {
    const payment = await sign();
    const first = await pay(payment);
    expect(first.status).toBe(200);
    expect(await pay(payment)).toEqual({ ...first, repeated: true });
    expect([world.mainnet.sent.length, lookups.audits.length]).toEqual([1, 1]);
  });
  it("gets it even when nothing is for sale any more, and after the authorization expired", async () => {
    const payment = await sign();
    const first = await pay(payment);
    vi.stubEnv("PQ402_AGENT_PAY_TO", "");
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3_600_000);
    resetRateLimiters();
    expect(await pay(payment)).toEqual({ ...first, repeated: true });
  });
  it("is one payment when it arrives several times at once", async () => {
    const payment = await sign();
    const answers = await Promise.all(Array.from({ length: 5 }, () => pay(payment)));
    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200, 200, 200]);
    for (const answer of answers) expect([answer.result, answer.receipt]).toEqual([answers[0]!.result, answers[0]!.receipt]);
    expect(new Set(world.mainnet.sent).size).toBe(1);
    expect([world.mainnet.landed.size, attempts()]).toEqual([1, ["settled"]]);
  });
  it("is finished after a server stopped between sending and storing", async () => {
    fastTimers();
    const payment = await sign();
    redis.fail = (command) => command[0] === "EVAL" && command.some((part) => part.startsWith("pq402:pay:receipt:"));
    expect(await pay(payment)).toMatchObject({ status: 503, charged: "unknown" });
    expect([world.mainnet.sent.length, attempts()]).toEqual([1, ["sent"]]);
    redis.fail = null;
    expect(await pay(payment)).toMatchObject({ status: 200, repeated: true, result: { address: target } });
    expect([world.mainnet.sent.length, lookups.audits.length]).toEqual([1, 1]);
  });
  it("is finished by the sweep when the buyer doesn't come back, and still has its data later", async () => {
    fastTimers();
    const payment = await sign();
    world.mainnet.onSend = (_, land) => land({ level: "confirmed" });
    expect(await pay(payment)).toMatchObject({ status: 503, error: "payment_processing", charged: "unknown", transaction: payment.transaction });
    world.mainnet.landed.get(payment.transaction)!.level = "finalized";
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 120_000);
    await sweep();
    expect(attempts()).toEqual(["settled"]);
    expect(await pay(payment)).toMatchObject({ status: 200, repeated: true, result: { address: target } });
    expect(world.mainnet.sent).toHaveLength(1);
  });
  it("stays unknown while nobody can say whether it landed", async () => {
    fastTimers();
    const payment = await sign();
    world.mainnet.onSend = () => { world.mainnet.down = () => true; };
    for (let i = 0; i < 2; i += 1) expect(await pay(payment)).toMatchObject({ status: 503, charged: "unknown" });
    expect(attempts()).toEqual(["sent"]);
    world.mainnet.down = null;
    world.mainnet.land(payment.signedTransaction);
    expect(await pay(payment)).toMatchObject({ status: 200, repeated: true });
    expect(world.mainnet.sent).toHaveLength(1);
  });
  it("is over once it can't land any more, and then a new one can be signed", async () => {
    fastTimers();
    const payment = await sign();
    world.mainnet.onSend = () => { world.mainnet.height += 400; };
    for (let i = 0; i < 2; i += 1) {
      const answer = await pay(payment);
      expect(answer).toMatchObject({ status: 402, error: "payment_expired", charged: false });
      expect(answer).not.toHaveProperty("result");
    }
    world.mainnet.onSend = null;
    forgetBlockhash();
    expect((await pay(await sign())).status).toBe(200);
  });
  it("delivers when the network refused it here and the buyer's copy landed all the same", async () => {
    const payment = await sign(auditUrl(), "SOL");
    world.mainnet.onSend = () => refuseSend("insufficient lamports");
    expect(await pay(payment)).toMatchObject({ status: 402, error: "insufficient_funds", charged: false });
    world.mainnet.land(payment.signedTransaction);
    const answer = await pay(payment);
    expect(answer).toMatchObject({ status: 200, result: { address: target } });
    expect(await pay(payment)).toEqual({ ...answer, repeated: true });
    expect(lookups.audits).toHaveLength(1);
  });
});

describe("a refusal that says nothing was paid", () => {
  it("doesn't count for a checkout, and gives way to a transfer that landed", async () => {
    const payment = await sign(auditUrl(), "SOL");
    world.mainnet.simulated = "BlockhashNotFound";
    expect(await pay(payment)).toMatchObject({ status: 402, error: "blockhash_not_found", charged: false });
    world.mainnet.simulated = null;
    expect(attempts()).toEqual([]);
    expect(await pay(payment)).toMatchObject({ status: 402, error: "blockhash_not_found", charged: false });
    expect(world.mainnet.sent).toEqual([]);
    world.mainnet.land(payment.signedTransaction);
    expect(await pay(payment)).toMatchObject({ status: 200, result: { address: target } });
  });
  it("isn't given when it can't be written down", async () => {
    const payment = await sign();
    world.mainnet.simulated = "BlockhashNotFound";
    redis.fail = ([name]) => name === "EVAL";
    expect(await pay(payment)).toMatchObject({ status: 503, charged: "unknown" });
  });
});

describe("each asset by itself", () => {
  const without = (address: string) => { world.mainnet.missingAccounts.add(address); forgetAvailability(); forgetRecipients(); };
  it("sells for SOL alone when the recipient has no USDC account, and refuses USDC before anything is sent", async () => {
    const usdc = await sign();
    without(usdcAccount(shop));
    expect(await status()).toEqual({ status: 200, available: true, assets: ["SOL"] });
    expect((await read(await visit(auditUrl()))).accepts).toMatchObject([{ asset: "SOL" }]);
    expect(await pay(usdc)).toMatchObject({ status: 402, error: "asset_mismatch", charged: false });
    nothingHappened();
    expect(lookups.audits).toEqual([]);
    expect((await pay(await sign(auditUrl(), "SOL"))).status).toBe(200);
  });
  it("sells for USDC alone when the recipient has a USDC account but doesn't exist itself", async () => {
    without(shop);
    expect(await status()).toEqual({ status: 200, available: true, assets: ["USDC"] });
  });
  it("doesn't offer an asset that it couldn't check", async () => {
    const { mainnetRpc } = world.facilitator, call = mainnetRpc!.call.bind(mainnetRpc);
    mainnetRpc!.call = (async (method: string, params?: unknown[]) => { if (JSON.stringify(params ?? "").includes(usdcAccount(shop))) throw new Error("offline"); return call(method, params); }) as never;
    expect(await status()).toMatchObject({ assets: ["SOL"] });
  });
  it.each(["USDC", "SOL"] as const)("finishes and repeats a %s payment that was sent while it was still offered", async (asset) => {
    fastTimers();
    const payment = await sign(auditUrl(), asset);
    world.mainnet.onSend = (_, land) => land({ level: "confirmed" });
    expect(await pay(payment)).toMatchObject({ status: 503, charged: "unknown" });
    world.mainnet.landed.get(payment.transaction)!.level = "finalized";
    without(asset === "USDC" ? usdcAccount(shop) : shop);
    const answer = await pay(payment);
    expect(answer).toMatchObject({ status: 200, result: { address: target } });
    expect(await pay(payment)).toEqual(answer);
  });
  it("delivers for a transfer that landed by itself, though its asset isn't offered any more", async () => {
    const payment = await sign(auditUrl(), "SOL");
    without(shop);
    world.mainnet.land(payment.signedTransaction);
    expect(await pay(payment)).toMatchObject({ status: 200, result: { address: target } });
  });
});

describe("what else could go wrong", () => {
  it("doesn't give the data to someone who only saw the transaction, or for another wallet", async () => {
    const payment = await sign();
    await pay(payment);
    const { authorization } = bridge(payment);
    const forged = signBridgeAuthorization({ ...authorization.fields, nonce: bytesToBase64(new Uint8Array(16)) }, authorizationKey);
    const answer = await pay(change(payment, { authorization: forged }));
    expect(answer).toMatchObject({ status: 402, error: "authorization_not_in_transaction", charged: "unknown" });
    expect(answer).not.toHaveProperty("result");
    for (const url of [auditUrl(shop), SNAPSHOT]) expect(await pay(payment, url)).toMatchObject({ status: 402, error: "resource_mismatch", charged: "unknown" });
    expect(lookups.audits).toEqual([target]);
  });
  it("delivers for a transfer that the buyer sent without waiting, even if the first lookup fails", async () => {
    for (const payment of [await sign(auditUrl(), "SOL"), await sign(auditUrl(), "SOL", { wallet: otherBuyer })]) {
      world.mainnet.land(payment.signedTransaction);
      lookups.fail = () => { throw new Unavailable("mainnet_unavailable"); };
      expect(await pay(payment)).toMatchObject({ status: 503, charged: "unknown" });
      lookups.fail = null;
      expect(await pay(payment)).toMatchObject({ status: 200, result: { address: target } });
    }
    expect(world.mainnet.sent).toEqual([]);
  });
  it("doesn't count a transfer that another route has taken already", async () => {
    const payment = await sign(auditUrl(), "SOL");
    world.mainnet.land(payment.signedTransaction);
    redis.data.set(payKeys.claim(`mainnet:${payment.transaction}`), "1");
    expect(await pay(payment)).toMatchObject({ status: 409, error: "payment_already_used", charged: "unknown" });
    expect(lookups.audits).toEqual([]);
  });
  it("says that a transfer which failed on Mainnet cost nothing", async () => {
    const payment = await sign();
    world.mainnet.land(payment.signedTransaction, { err: { InstructionError: [0, "Custom"] } });
    expect(await pay(payment)).toMatchObject({ status: 402, error: "transaction_failed", charged: false });
    expect(lookups.audits).toEqual([]);
  });
});

describe("whether it is offered", () => {
  it("says so with ?status, which asks for nothing", async () => {
    expect(await status()).toEqual({ status: 200, available: true, assets: ["SOL", "USDC"] });
    expect(await read(await visit(`${SNAPSHOT}?status`))).toEqual({ status: 200, available: true, assets: ["SOL", "USDC"] });
  });
  it.each<[string, () => unknown]>([
    ["no recipient", () => vi.stubEnv("PQ402_AGENT_PAY_TO", "")],
    ["a recipient that isn't an address", () => vi.stubEnv("PQ402_AGENT_PAY_TO", "shop")],
    ["a recipient that is a program's address", () => vi.stubEnv("PQ402_AGENT_PAY_TO", facilitatorAddress)],
    ["a recipient that isn't on Mainnet yet", () => { world.mainnet.missingAccounts.add(shop); world.mainnet.missingAccounts.add(usdcAccount(shop)); }],
    ["a temporary receipt key", () => Object.assign(world.facilitator.keys, { ephemeral: true })],
    ["no shared store", () => vi.stubEnv("KV_REST_API_URL", "")],
    ["a store that doesn't answer", () => { redis.fail = () => true; }],
    ["no Mainnet RPC server", () => { Object.defineProperty(world.facilitator, "mainnetRpc", { value: null }); }],
    ["an RPC server that doesn't answer", () => { world.mainnet.down = () => true; }],
    ["an RPC server on another network", () => { const { mainnetRpc } = world.facilitator; const call = mainnetRpc!.call.bind(mainnetRpc); mainnetRpc!.call = (async (method: string, params?: unknown[]) => (method === "getGenesisHash" ? "another" : call(method, params))) as never; }],
  ])("isn't with %s", async (_, breakIt) => {
    const payment = await sign();
    forgetAvailability(); forgetRecipients();
    if (world.facilitator.mainnetRpc) Object.assign(world.facilitator.mainnetRpc, { genesis: null, ready: null });
    breakIt();
    expect(await status()).toEqual({ status: 200, available: false });
    for (const url of [auditUrl(), SNAPSHOT]) {
      const response = await visit(url);
      expect(response.headers.get("PAYMENT-REQUIRED")).toBeNull();
      const body = await read(response);
      expect(body).toMatchObject({ status: 503, error: "mainnet_payments_unavailable", charged: false });
      expect(body).not.toHaveProperty("accepts");
    }
    expect((await pay(payment)).status).toBe(503);
    expect(world.mainnet.sent).toEqual([]);
    expect(lookups.audits).toEqual([]);
  });
});
