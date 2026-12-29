import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentFromKeypair, base58Encode, bridgeFetch, bytesToBase64, checkQavviVerdict, computeTransactionId, createFacilitator, createPaymentPayload, createPaywall, decodeHeaderJson, deriveMlDsa44Keypair, deriveMlDsa65Keypair,
  encodeHeaderJson, HEADER_PAYMENT_REQUIRED, HEADER_PAYMENT_SIGNATURE, HEADER_PQ402_RECEIPT, HEADER_PQ402_TRANSACTION, mainnetWalletFromSecretKey, MemoryPaymentStore, NETWORK_MAINNET_BRIDGE,
  PQ402_API_BASE, receiptKeyFingerprint, signDeliveryReceipt, verifyReceipt,
  type BridgePaymentOptions, type Facilitator, type FacilitatorRequest, type PaymentRequired, type SignedDeliveryReceipt,
} from "../src/index.js";
import { pq402Middleware as expressMiddleware } from "../src/middleware/express.js";
import { pq402Middleware as honoMiddleware } from "../src/middleware/hono.js";
import { PQ402OptionsError, withPQ402, type PQ402Options, type VerifiedPayment } from "../src/middleware/next.js";
import { createQavviBridgeReview } from "../src/qavvi/index.js";
import { FakeMainnet } from "./fake-mainnet.js";
import { fakeEvidence } from "./fake-qavvi.js";
import { FakeRpc } from "./fake-rpc.js";

/** Only the call that asks Qavvi's server is replaced. */
const qavvi = vi.hoisted(() => ({ sol: vi.fn() }));
vi.mock("@qavvi/capsules/payment", () => ({ reviewMainnetPayment: qavvi.sol }));

const example = (name: string) => createRequire(new URL(`../../../examples/${name}/package.json`, import.meta.url));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const express = example("express-paywall")("express") as any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { Hono } = (await import(pathToFileURL(example("hono-paywall").resolve("hono")).href)) as any;

const fill = (n: number) => new Uint8Array(32).fill(n);
const keypair = deriveMlDsa44Keypair(fill(11));
const receiptKey = deriveMlDsa65Keypair(fill(12));
const otherKey = deriveMlDsa65Keypair(fill(13));
const agent = agentFromKeypair(deriveMlDsa44Keypair(fill(21)));
const buyer = mainnetWalletFromSecretKey(fill(31));
const seller = mainnetWalletFromSecretKey(fill(32)).address;
const API = "https://facilitator.test/api/v1";

let rpc: FakeRpc;
let chain: FakeMainnet;
let facilitator: Facilitator;
let options: PQ402Options;
let blockhash = 0;
/** Changes what the remote facilitator answers. */
let change: (path: string, answer: Record<string, unknown>) => Record<string, unknown>;
let calls: string[];
let networkDown = "";

/** The facilitator, reached over HTTP as a remote one is. */
const remote = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = String(input).split("/").at(-1)!;
  calls.push(String(input));
  if (path === networkDown) throw new Error("https://internal.test/?key=secret");
  const body = init?.body ? (JSON.parse(String(init.body)) as FacilitatorRequest) : undefined;
  const answer = path === "status" ? await facilitator.getStatus() : path === "verify" ? await facilitator.verify(body!) : await facilitator.settle(body!);
  return Response.json(change(path, answer as unknown as Record<string, unknown>));
}) as typeof fetch;

beforeEach(() => {
  rpc = new FakeRpc();
  vi.spyOn(rpc, "getLatestBlockhash").mockImplementation(async () => ({ blockhash: base58Encode(fill((blockhash += 1))), lastValidBlockHeight: 1 }));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  chain = new FakeMainnet();
  chain.sol.set(buyer.address, 1_000_000_000n);
  chain.sol.set(seller, 1_000_000_000n);
  chain.usdc.set(buyer.address, 50_000_000n);
  chain.usdc.set(seller, 0n);
  facilitator = createFacilitator({
    keys: { mldsa44: { ...agentFromKeypair(keypair), keypair }, mldsa65: receiptKey, ephemeral: false },
    rpc, store: new MemoryPaymentStore(), mainnetRpc: chain.rpc(), autoAirdrop: false,
  });
  change = (_path, answer) => answer;
  calls = [];
  networkDown = "";
  // The paywall asks Edgenet itself for a blockhash.
  vi.stubGlobal("fetch", async () => { throw new Error("no network in tests"); });
  options = { price: "0.001", asset: "SOL", recipient: seller, facilitatorUrl: API, fetch: remote };
});
const servers: Array<{ close(): void }> = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  ran.mockReset();
});

type Send = (path: string, init?: RequestInit) => Promise<Response>;
const realFetch = globalThis.fetch;
/** What the paid handler got. */
const ran = vi.fn<(payment: VerifiedPayment) => void>();
const broke = (path: string) => { if (path === "/throws") throw new Error("handler broke"); };

const frameworks: Record<string, (given: PQ402Options) => Promise<Send>> = {
  async next(given) {
    const route = withPQ402(given, async (request, { payment }) => {
      ran(payment);
      broke(new URL(request.url).pathname);
      return Response.json({ transaction: payment.receipt.fields.transaction, sent: Object.keys((await request.json()) as object) });
    });
    return (path, init) => route(new Request(`https://shop.test${path}`, init), { params: Promise.resolve({}) });
  },
  async hono(given) {
    const app = new Hono();
    app.use(honoMiddleware({ ...given }));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    app.all("*", async (c: any) => {
      ran(c.get("payment"));
      broke(c.req.path);
      return c.json({ transaction: c.get("payment").receipt.fields.transaction, sent: Object.keys(await c.req.json()) });
    });
    return async (path, init) => app.fetch(new Request(`https://shop.test${path}`, init));
  },
  async express(given) {
    const app = express();
    app.set("env", "test");
    app.use(expressMiddleware({ ...given, origin: "https://shop.test" }), express.json());
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    app.use((req: any, res: any) => {
      ran(res.locals.payment);
      broke(req.path);
      res.json({ transaction: res.locals.payment.receipt.fields.transaction, sent: Object.keys(req.body) });
    });
    const server = app.listen(0, "127.0.0.1");
    servers.push(server);
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    return (path, init) => realFetch(`http://127.0.0.1:${port}${path}`, { redirect: "manual", ...init });
  },
};

const termsOf = (answer: Response) => decodeHeaderJson<PaymentRequired>(answer.headers.get(HEADER_PAYMENT_REQUIRED)!);
async function proof(answer: Response, over: (required: PaymentRequired) => void = () => undefined): Promise<RequestInit> {
  expect(answer.status).toBe(402);
  const required = termsOf(answer);
  required.accepts[0]!.extra!.recentBlockhash ??= (await rpc.getLatestBlockhash()).blockhash;
  over(required);
  const paymentPayload = await createPaymentPayload({ required, requirements: required.accepts[0]!, keys: { agent } });
  return { method: "POST", headers: { [HEADER_PAYMENT_SIGNATURE]: "body", "content-type": "application/json" }, body: JSON.stringify({ paymentPayload }) };
}
/** The transaction ID of an Edgenet payment, from the payment itself. */
const sentId = ({ body }: RequestInit) => computeTransactionId(Buffer.from((JSON.parse(String(body)) as { paymentPayload: { payload: { transaction: string } } }).paymentPayload.payload.transaction, "base64"));
const payMainnet = (send: (init?: RequestInit) => Promise<Response>) => bridgeFetch("https://shop.test/report", undefined, {
  wallet: buyer, authorizationKey: deriveMlDsa65Keypair(fill(34)), rpc: chain.rpc(), api: API, maxLamports: 1_000_000n,
  fetch: (async (input, init) => (String(input).startsWith(API) ? remote(input, init) : send(init))) as typeof fetch,
});
/** A Mainnet payment that leaves it to a custom facilitator to send the transfer. */
const withoutId = (send: Send): Send => (path, init) => {
  if (!init?.body) return send(path, init);
  const body = JSON.parse(String(init.body)) as { paymentPayload: { payload: { transaction?: string } } };
  delete body.paymentPayload.payload.transaction;
  return send(path, { ...init, body: JSON.stringify(body) });
};
/** Returns the ID of the transfer that such a facilitator says it sent. */
function customBridge(): string {
  const transaction = base58Encode(new Uint8Array(64).fill(7));
  change = (path, answer) => (path === "verify" ? { isValid: true } : path === "settle" ? { success: true, network: NETWORK_MAINNET_BRIDGE, transaction } : answer);
  return transaction;
}
const outcome = async (response: Response) => [response.status, ((await response.json()) as { error?: string }).error];
const settles = () => calls.filter((url) => url.endsWith("/settle")).length;

describe.each(Object.keys(frameworks))("three lines in %s", (name) => {
  const start = (over: Partial<PQ402Options> = {}) => frameworks[name]!({ ...options, ...over });

  it("asks for the price, takes the payment and hands over a verified receipt", async () => {
    const send = await start({ receiptKey: receiptKeyFingerprint(receiptKey.publicKey) });
    const unpaid = await send("/report");
    expect(termsOf(unpaid).accepts).toMatchObject([{ network: "solana-edgenet-pq", asset: "SOL", amount: "1000000", payTo: seller }]);
    expect(termsOf(unpaid).accepts[0]!.extra).not.toHaveProperty("requireQavviCapsule");
    const paid = await send("/report", await proof(unpaid));
    expect(paid.status).toBe(200);
    const receipt = decodeHeaderJson<SignedDeliveryReceipt>(paid.headers.get(HEADER_PQ402_RECEIPT)!);
    expect(verifyReceipt(receipt, { trustedKeys: receiptKey.publicKey, payTo: seller, minAmount: 1_000_000n, resource: "https://shop.test/report" }).valid).toBe(true);
    // The body is still there for the handler.
    expect(await paid.json()).toEqual({ transaction: receipt.fields.transaction, sent: ["paymentPayload"] });
    expect(ran).toHaveBeenCalledTimes(1);
    expect(ran.mock.calls[0]![0]).toMatchObject({ receipt, settle: { success: true }, requirements: { amount: "1000000" } });
    expect(paid.headers.get("cache-control")).toBe("private, no-store");
  });

  it("refuses a payment that is too small, changed or used before", async () => {
    const send = await start();
    // Signs less than it claims.
    const low = await proof(await send("/report"), ({ accepts }) => { accepts[0]!.amount = "999999"; });
    const small = await send("/report", { ...low, body: String(low.body).replaceAll('"amount":"999999"', '"amount":"1000000"') });
    expect(await outcome(small)).toEqual([402, "insufficient_amount"]);
    const good = await proof(await send("/report"));
    const { paymentPayload } = JSON.parse(String(good.body)) as { paymentPayload: { payload: { transaction: string } } };
    const wire = Buffer.from(paymentPayload.payload.transaction, "base64");
    wire[wire.length - 1]! ^= 1;
    paymentPayload.payload.transaction = wire.toString("base64");
    expect((await send("/report", { ...good, body: JSON.stringify({ paymentPayload }) })).status).toBe(402);
    expect(settles()).toBe(0);
    expect(ran).not.toHaveBeenCalled();
    expect((await send("/report", good)).status).toBe(200);
    expect(await outcome(await send("/report", good))).toEqual([402, "transaction_replayed"]);
    expect(ran).toHaveBeenCalledTimes(1);
  });

  it("asks nobody to pay a facilitator that has another receipt key", async () => {
    const send = await start({ receiptKey: bytesToBase64(otherKey.publicKey) });
    expect(await outcome(await send("/report"))).toEqual([502, "facilitator_key_mismatch"]);
  });

  it("asks nobody to pay a facilitator that names no receipt key", async () => {
    const send = await start({ receiptKey: bytesToBase64(receiptKey.publicKey) });
    change = (path, answer) => (path === "status" ? { ...(answer as object), receiptPublicKey: undefined } : answer);
    expect(await outcome(await send("/report"))).toEqual([502, "facilitator_unreachable"]);
    expect(settles()).toBe(0);
  });

  it.each<[string, (receipt: SignedDeliveryReceipt) => SignedDeliveryReceipt | undefined]>([
    ["signed by another key", ({ fields }) => signDeliveryReceipt(fields, otherKey)],
    ["for another address", ({ fields }) => signDeliveryReceipt({ ...fields, payTo: buyer.address }, receiptKey)],
    ["for less", ({ fields }) => signDeliveryReceipt({ ...fields, amount: "999999" }, receiptKey)],
    ["for another URL", ({ fields }) => signDeliveryReceipt({ ...fields, resource: "https://shop.test/other" }, receiptKey)],
    ["for another transaction", ({ fields }) => signDeliveryReceipt({ ...fields, transaction: "ab".repeat(32) }, receiptKey)],
    ["missing", () => undefined],
  ])("serves nothing for a receipt that is %s", async (_name, forge) => {
    change = (path, answer) => (path === "settle" ? { ...answer, receipt: forge(answer.receipt as SignedDeliveryReceipt) } : answer);
    const send = await start();
    const response = await send("/report", await proof(await send("/report")));
    expect(response.headers.get(HEADER_PQ402_TRANSACTION)).toMatch(/^[0-9a-f]{64}$/);
    expect(response.headers.get(HEADER_PQ402_RECEIPT)).toBeNull();
    expect(await outcome(response)).toEqual([502, "receipt_not_verified"]);
    expect(ran).not.toHaveBeenCalled();
  });

  // Everything about the old answer is genuine: the key, price, address and URL.
  it("serves nothing for an old answer to another payment", async () => {
    const send = await start();
    let old: Record<string, unknown> | undefined;
    change = (path, answer) => (path === "settle" ? (old ??= answer) : answer);
    expect((await send("/report", await proof(await send("/report")))).status).toBe(200);
    const init = await proof(await send("/report"));
    const response = await send("/report", init);
    expect(response.headers.get(HEADER_PQ402_TRANSACTION)).toBe(sentId(init));
    expect(sentId(init)).not.toBe(old!.transaction);
    expect(response.headers.get(HEADER_PQ402_RECEIPT)).toBeNull();
    expect(await outcome(response)).toEqual([502, "receipt_not_verified"]);
    expect(ran).toHaveBeenCalledTimes(1);
  });

  it.each(["Edgenet", "Mainnet Bridge"])("hands over only the receipt that was checked on %s", async (network) => {
    const send = await start(network === "Edgenet" ? {} : { network: NETWORK_MAINNET_BRIDGE });
    const forged = { transaction: "ab".repeat(32), payer: "forged" };
    let genuine: SignedDeliveryReceipt;
    for (const wrap of [(receipt: object) => ({ receipt, fields: forged }), JSON.stringify]) {
      change = (path, answer) => {
        if (path !== "settle") return answer;
        genuine = answer.receipt as SignedDeliveryReceipt;
        return { ...answer, receipt: wrap(genuine) };
      };
      const response = network === "Edgenet" ? await send("/report", await proof(await send("/report"))) : (await payMainnet((init) => send("/report", init))).response;
      expect(response.status).toBe(200);
      expect(ran.mock.lastCall![0].receipt).toEqual(genuine!);
      expect(ran.mock.lastCall![0].settle.receipt).toEqual(genuine!);
      expect(decodeHeaderJson(response.headers.get(HEADER_PQ402_RECEIPT)!)).toEqual(genuine!);
    }
  });

  it("doesn't settle an Edgenet payment whose ID can't be worked out", async () => {
    change = (path, answer) => (path === "verify" ? { isValid: true } : answer);
    const send = await start();
    const init = await proof(await send("/report"));
    const { paymentPayload } = JSON.parse(String(init.body)) as { paymentPayload: { payload: { transaction: string } } };
    paymentPayload.payload.transaction = "gg--";
    expect(await outcome(await send("/report", { ...init, body: JSON.stringify({ paymentPayload }) }))).toEqual([402, "invalid_payload"]);
    expect(settles()).toBe(0);
    expect(ran).not.toHaveBeenCalled();
  });

  it.each(["", undefined])("serves nothing if the facilitator names the transaction as %o", async (transaction) => {
    change = (path, answer) => (path === "settle" ? { ...answer, transaction } : answer);
    const send = await start();
    expect(await outcome(await send("/report", await proof(await send("/report"))))).toEqual([502, "receipt_not_verified"]);
    expect(ran).not.toHaveBeenCalled();
  });

  it("takes no payment while the receipt key is unknown or the facilitator is down, and hides why", async () => {
    const send = await start();
    const init = await proof(await send("/report"));
    networkDown = "status";
    expect(await outcome(await send("/report", init))).toEqual([502, "facilitator_unreachable"]);
    expect(settles()).toBe(0);
    networkDown = "verify";
    const text = await (await send("/report", init)).text();
    expect(text).toContain("facilitator_unreachable");
    expect(text).not.toContain("secret");
    expect(rpc.sent).toHaveLength(0);
  });

  it("keeps the receipt if the handler fails", async () => {
    const send = await start();
    const response = await send("/throws", await proof(await send("/throws")));
    expect(response.status).toBe(500);
    expect(response.headers.get(HEADER_PQ402_RECEIPT)).toBeTruthy();
    expect(ran).toHaveBeenCalledTimes(1);
  });

  it("never charges for HEAD or OPTIONS", async () => {
    const send = await start();
    await proof(await send("/report"));
    const head = await send("/report", { method: "HEAD" });
    expect([head.status, termsOf(head).accepts.length]).toEqual([402, 1]);
    expect((await send("/report", { method: "OPTIONS" })).status).toBe(204);
    expect(ran).not.toHaveBeenCalled();
  });

  describe("on Mainnet Bridge", () => {
    const mainnet = { network: NETWORK_MAINNET_BRIDGE } as const;
    let send: Send;
    const wallet = (over: Partial<BridgePaymentOptions> = {}): BridgePaymentOptions => ({
      wallet: buyer, authorizationKey: deriveMlDsa65Keypair(fill(34)), rpc: chain.rpc(), api: API, maxLamports: 1_000_000n,
      fetch: (async (input, init) => (String(input).startsWith(API) ? remote(input, init) : send(new URL(String(input)).pathname, init))) as typeof fetch, ...over,
    });
    const review: BridgePaymentOptions["review"] = (request) => {
      qavvi.sol.mockImplementation(async (asked: { sender: string; recipient: string; lamports: string; challenge: string }) => ({
        review: fakeEvidence(asked, "1".repeat(64), Date.parse("2026-12-26T12:00:00.000Z")),
        transfer: { ...asked, recentBlockhash: request.recentBlockhash, format: "v0" }, workerPin: "pin", expiresAt: Date.now() + 60_000,
      }));
      return createQavviBridgeReview()(request);
    };
    const buy = (over?: Partial<BridgePaymentOptions>) => bridgeFetch("https://shop.test/report", undefined, wallet(over));

    it("takes USDC", async () => {
      send = await start({ ...mainnet, asset: "USDC", price: "1.5" });
      const { response } = await buy({ maxLamports: undefined, maxUsdc: 1_500_000n });
      expect(response.status).toBe(200);
      expect(ran.mock.calls[0]![0].receipt.fields).toMatchObject({ asset: "USDC", amount: "1500000", payTo: seller, payer: buyer.address });
      expect(chain.usdc.get(seller)).toBe(1_500_000n);
    });

    it("serves nothing for an old answer to another payment", async () => {
      send = await start(mainnet);
      let old: Record<string, unknown> | undefined;
      change = (path, answer) => (path === "settle" ? (old ??= answer) : answer);
      expect((await buy()).response.status).toBe(200);
      const { response, payment } = await buy();
      const { transaction } = payment!;
      expect(transaction).not.toBe(old!.transaction);
      expect(response.headers.get(HEADER_PQ402_TRANSACTION)).toBe(transaction);
      expect(await outcome(response)).toEqual([502, "receipt_not_verified"]);
      expect(ran).toHaveBeenCalledTimes(1);
    });

    it("names the transaction that the facilitator sent if the payment holds none", async () => {
      send = withoutId(await start(mainnet));
      const settled = customBridge();
      const { response } = await buy();
      expect(response.headers.get(HEADER_PQ402_TRANSACTION)).toBe(settled);
      expect(await outcome(response)).toEqual([502, "receipt_not_verified"]);
      expect(ran).not.toHaveBeenCalled();
    });

    it("with requireQavvi, says so in the terms and takes a reviewed payment", async () => {
      send = await start({ ...mainnet, requireQavvi: true });
      expect(termsOf(await send("/report")).accepts[0]!.extra).toMatchObject({ requireQavviCapsule: true, submit: "client-reviewed" });
      const { response } = await buy({ review });
      expect(response.status).toBe(200);
      expect(checkQavviVerdict(ran.mock.calls[0]![0].receipt.fields as never)).toBeNull();
    });

    it("with requireQavvi, a buyer without a review or its verdict signs nothing", async () => {
      send = await start({ ...mainnet, requireQavvi: true });
      const before = chain.sol.get(seller);
      const signTransaction = vi.fn(buyer.signTransaction);
      const watched = { wallet: { ...buyer, signTransaction } };
      await expect(buy(watched)).rejects.toThrow("so nothing was signed");
      await expect(buy({ ...watched, bindTransaction: true })).rejects.toThrow("so nothing was signed");
      const old: BridgePaymentOptions["review"] = async (request) => ({ evidence: (await review!(request)).evidence });
      await expect(buy({ ...watched, review: old })).rejects.toThrow("this review has none, so nothing was signed");
      expect(signTransaction).not.toHaveBeenCalled();
      expect(chain.sol.get(seller)).toBe(before);
    });

    it("with requireQavvi, refuses a payment without a review before settling it", async () => {
      const open = await start({ ...mainnet, requireQavvi: true });
      // A client that ignores the terms.
      send = async (path, init) => {
        const answer = await open(path, init);
        if (answer.status !== 402) return answer;
        const terms = termsOf(answer);
        for (const { extra } of terms.accepts) { delete extra!.requireQavviCapsule; delete extra!.submit; }
        return new Response(JSON.stringify(terms), { status: 402, headers: { "content-type": "application/json", "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(terms)).toString("base64") } });
      };
      for (const over of [{}, { bindTransaction: true }]) {
        const { response, receipt, payment } = await buy(over);
        expect(response.headers.get(HEADER_PQ402_TRANSACTION)).toBe(payment!.transaction);
        expect(await outcome(response)).toEqual([403, "qavvi_review_required"]);
        expect(receipt).toBeNull();
      }
      expect(settles()).toBe(0);
      expect(ran).not.toHaveBeenCalled();
    });

    it.each<[string, string, (fields: Record<string, unknown>) => void, string?]>([
      ["no digest of the review", "qavvi_review_required", (fields) => delete fields.qavviCapsuleReview],
      ["no verdict", "qavvi_review_required", (fields) => delete fields.qavviVerdict],
      ["no digest of the transaction", "transaction_digest_required", (fields) => delete fields.transactionDigest],
      ["a verdict for another transaction", "qavvi_verdict_mismatch", (fields) => { fields.transactionDigest = "ab".repeat(32); }],
      ["a verdict for another amount", "qavvi_verdict_mismatch", (fields) => { fields.amount = "2"; }],
      ["a verdict for another payer", "qavvi_verdict_mismatch", () => undefined, "11111111111111111111111111111112"],
      ["a payer that the facilitator doesn't name", "qavvi_verdict_mismatch", () => undefined, ""],
    ])("with requireQavvi, doesn't rely on the facilitator to notice %s", async (_name, code, edit, payer = buyer.address) => {
      const open = await start({ ...mainnet, requireQavvi: true });
      change = (path, answer) => (path === "verify" ? { isValid: true, ...(payer && { payer }) } : answer);
      send = async (path, init) => {
        if (!init?.body) return open(path, init);
        const body = JSON.parse(String(init.body)) as { paymentPayload: { payload: { authorization: { fields: Record<string, unknown> } } } };
        edit(body.paymentPayload.payload.authorization.fields);
        return open(path, { ...init, body: JSON.stringify(body) });
      };
      expect(await outcome((await buy({ review })).response)).toEqual([403, code]);
      expect(settles()).toBe(0);
      expect(ran).not.toHaveBeenCalled();
    });

    it("asks nobody to pay while Mainnet can't be checked", async () => {
      send = await start(mainnet);
      networkDown = "status";
      expect(await outcome(await send("/report"))).toEqual([503, "mainnet_unavailable"]);
    });
  });
});

describe("the options", () => {
  const amount = async (over: Partial<PQ402Options>) => {
    const app = new Hono();
    app.use(honoMiddleware({ ...options, ...over }));
    return termsOf(await app.fetch(new Request("https://shop.test/"))).accepts[0]!.amount;
  };
  const usdc = { asset: "USDC", network: NETWORK_MAINNET_BRIDGE } as const;

  it.each<[Partial<PQ402Options>, string]>([
    [{ price: "0.001" }, "1000000"],
    [{ price: "0.000000001" }, "1"],
    [{ price: "0.3 SOL" }, "300000000"],
    [{ price: "2 SOL" }, "2000000000"],
    [{ price: "2.0" }, "2000000000"],
    [{ price: 5_000n }, "5000"],
    // As a float this would lose its last digits.
    [{ price: "9007199.254740993" }, "9007199254740993"],
    [{ price: "4.35", ...usdc }, "4350000"],
    [{ price: "5 USDC", ...usdc }, "5000000"],
    [{ price: 1n, ...usdc }, "1"],
  ])("reads %o exactly", async (over, expected) => expect(await amount(over)).toBe(expected));

  it.each<[string, Record<string, unknown>]>([
    ["price", { price: 0.001 }],
    ["price", { price: 1_000_000 }],
    ["price", { price: "5" }],
    ["price", { price: "1000000" }],
    ["price", { price: "0.0" }],
    ["price", { price: 0n }],
    ["price", { price: -1n }],
    ["price", { price: "-0.1" }],
    ["price", { price: "1e-3" }],
    ["price", { price: ".5" }],
    ["price", { price: "0,5" }],
    ["price", { price: "$0.50" }],
    ["price", { price: " 0.5" }],
    ["price", { price: "01.5" }],
    ["price", { price: "0.0000000001" }],
    ["price", { price: "0.5 USDC" }],
    ["price", { price: "0.0000001", ...usdc }],
    ["price", { price: "99999999999.0" }],
    ["asset", { asset: "USDC" }],
    ["asset", { asset: "ETH" }],
    ["recipient", { recipient: "YOUR_SOLANA_ADDRESS" }],
    ["recipient", { recipient: undefined }],
    ["recipient", { ...usdc, recipient: agent.address ? base58Encode(agent.address) : "" }],
    ["network", { network: "mainnet" }],
    ["network", { network: undefined }],
    ["facilitatorUrl", { facilitatorUrl: "http://facilitator.test" }],
    ["facilitatorUrl", { facilitatorUrl: "nonsense" }],
    ["receiptKey", { receiptKey: "abc" }],
    ["requireQavvi", { requireQavvi: true }],
    ["requireQavvi", { ...usdc, requireQavvi: "yes" }],
    ["requireQavvi", { ...usdc, requireQavvi: undefined }],
    ["requireQuavvi", { ...usdc, requireQuavvi: true }],
    ["options", { origin: "https://shop.test/path" }],
  ])("refuse a wrong %s: %o", (option, over) => {
    const given = { ...options, ...over } as PQ402Options;
    for (const middleware of [honoMiddleware, expressMiddleware]) {
      let error: unknown;
      try { middleware(given); } catch (thrown) { error = thrown; }
      expect(error).toMatchObject({ name: "PQ402OptionsError", option });
    }
  });

  it("in Next.js are checked on the first request", async () => {
    const route = withPQ402({ ...options, price: "5" }, () => new Response("x"));
    await expect(route(new Request("https://shop.test/"), { params: Promise.resolve({}) })).rejects.toBeInstanceOf(PQ402OptionsError);
  });

  it("local-sim needs the simulator's address", () => {
    expect(() => honoMiddleware({ price: "0.001", asset: "SOL", recipient: seller, network: "local-sim" })).toThrow("facilitatorUrl");
    expect(() => honoMiddleware({ ...options, network: "local-sim", facilitatorUrl: "http://localhost:4020/api/v1" })).not.toThrow();
  });

  it("default to PQ402's hosted API on Edgenet, held to its built-in key", async () => {
    const app = new Hono();
    app.use(honoMiddleware({ price: "0.001", asset: "SOL", recipient: seller, fetch: remote }));
    // This stand-in answers at the hosted address, but it can't have the hosted key.
    expect(await outcome(await app.fetch(new Request("https://shop.test/")))).toEqual([502, "facilitator_key_mismatch"]);
    expect(calls).toEqual([`${PQ402_API_BASE}/status`]);
  });
});

it("finds a payment in the header too", async () => {
  const send = await frameworks.hono!(options);
  const { body } = await proof(await send("/report"));
  const header = encodeHeaderJson((JSON.parse(String(body)) as { paymentPayload: unknown }).paymentPayload);
  await send("/report", { headers: { [HEADER_PAYMENT_SIGNATURE]: header } });
  expect(ran).toHaveBeenCalledTimes(1);
});

describe("createPaywall alone", () => {
  const open = (over: object = {}) => {
    const paywall = createPaywall({ priceLamports: 1_000_000, payTo: seller, facilitatorUrl: API, fetch: remote, ...over });
    const served = vi.fn(() => new Response("report"));
    return { served, send: (init?: RequestInit) => paywall(new Request("https://shop.test/report", init), served) };
  };

  it.each(["Edgenet", "Mainnet Bridge"])("refuses an answer about another payment on %s", async (network) => {
    const { served, send } = open(network === "Edgenet" ? {} : { networks: [NETWORK_MAINNET_BRIDGE] });
    const pay = async () => {
      if (network !== "Edgenet") {
        const { response, payment } = await payMainnet(send);
        return { response, transaction: payment!.transaction };
      }
      const init = await proof(await send());
      return { response: await send(init), transaction: sentId(init) };
    };
    let old: Record<string, unknown> | undefined;
    change = (path, answer) => (path === "settle" ? (old ??= answer) : answer);
    expect((await pay()).response.status).toBe(200);
    const { response, transaction } = await pay();
    expect(response.headers.get(HEADER_PQ402_TRANSACTION)).toBe(transaction);
    expect(await outcome(response)).toEqual([502, "receipt_not_verified"]);
    expect(served).toHaveBeenCalledTimes(1);
  });

  // A facilitator of someone's own may do this. Refusing it would cost buyers who have paid.
  it.each(["", undefined, "settlement-17"])("still takes a custom facilitator that names the transaction as %o", async (transaction) => {
    const { served, send } = open();
    change = (path, answer) => (path === "settle" ? { success: true, network: answer.network, transaction } : answer);
    expect((await send(await proof(await send()))).status).toBe(200);
    expect(served).toHaveBeenCalledTimes(1);
  });

  it("still takes a custom Mainnet facilitator that sends the transfer itself", async () => {
    const { served, send } = open({ networks: [NETWORK_MAINNET_BRIDGE] });
    const settled = customBridge();
    const { response } = await payMainnet((init) => withoutId((_path, given) => send(given))("/report", init));
    expect(response.status).toBe(200);
    expect(response.headers.get(HEADER_PQ402_TRANSACTION)).toBe(settled);
    expect(served).toHaveBeenCalledTimes(1);
  });
});
