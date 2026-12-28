import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  base58Decode, base58Encode, base64ToBytes, bytesToBase64, buildBridgeTransaction, checkBridgeInstructions, deriveMlDsa65Keypair, encodeHeaderJson, mainnetWalletFromSecretKey, NETWORK_MAINNET_BRIDGE,
  signDeliveryReceipt, verifyBridgeAuthorization, type DeliveryReceiptFields, type PaymentRequired, type SignedBridgeAuthorization,
} from "@pq402xyz/sdk";
import { mainnetAvailable, mainnetStatus, payOnMainnet, pendingPayments, resumePayment, type MainnetOrder } from "../src/lib/agent-mainnet-client";
import { MAINNET_TOOLS, type ConnectedWallet, type MainnetStage, type Signed } from "../src/lib/agent-chat-rules";
import { checkSigned } from "../src/lib/quantum-proof";
import { WalletError } from "../src/lib/wallet-standard";

/** The server is a stub that follows docs/PROTOCOL.md. The keys are throwaway ones, and every signature and check is the SDK's own. */
const ORIGIN = "https://pq402.com";
const seed = (n: number) => new Uint8Array(32).fill(n);
const signer = mainnetWalletFromSecretKey(seed(31));
const shop = mainnetWalletFromSecretKey(seed(41)).address, stranger = mainnetWalletFromSecretKey(seed(42)).address;
const receiptKey = deriveMlDsa65Keypair(seed(12)), otherKey = deriveMlDsa65Keypair(seed(13));
const authorizationKey = deriveMlDsa65Keypair(seed(23));
const ALL: MainnetStage[] = ["price", "authorizing", "approving", "settling", "receipt"];

type Body = { paymentPayload: { payload: { authorization: SignedBridgeAuthorization; transaction: string; signedTransaction: string } } };
type Server = {
  terms: (required: PaymentRequired) => void;
  receipt: (fields: DeliveryReceiptFields) => void;
  key: typeof receiptKey;
  /** Answers a payment instead of settling it. */
  answer: ((settle: () => Response) => Response | Promise<Response>) | null;
  payments: string[];
  /** Transactions that landed. The same one lands once. */
  landed: Set<string>;
  requests: string[];
};
let server: Server;
/** As much of the browser's lock manager as is used. Each test has its own, so a request that never ends holds up no other test. */
class Locks {
  held = new Set<string>();
  async request(name: string, _: object, run: (lock: object | null) => Promise<void> | undefined) {
    if (this.held.has(name)) return run(null);
    this.held.add(name);
    try { return await run({}); } finally { this.held.delete(name); }
  }
}
let stored: Map<string, string>;

function settle(url: string, { paymentPayload: { payload } }: Body): Response {
  const { fields, hash } = payload.authorization;
  server.landed.add(payload.transaction);
  const receipt: DeliveryReceiptFields = {
    mode: NETWORK_MAINNET_BRIDGE, network: NETWORK_MAINNET_BRIDGE, transaction: payload.transaction, payer: signer.address, payTo: fields.payTo, amount: fields.amount, asset: fields.asset,
    resource: url, settledAt: new Date().toISOString(), authorizationHash: hash,
  };
  server.receipt(receipt);
  const signed = signDeliveryReceipt(receipt, server.key);
  return Response.json({ ok: true, result: { slot: 7 }, transaction: payload.transaction, receipt: signed }, { headers: { "X-PQ402-Receipt": encodeHeaderJson(signed) } });
}

const fakeFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input), ORIGIN);
  server.requests.push(`${init?.method ?? "GET"} ${url.pathname}`);
  if (url.pathname === "/api/v1/status") return Response.json({ receiptPublicKey: bytesToBase64(receiptKey.publicKey), modes: [NETWORK_MAINNET_BRIDGE], replayProtection: { ready: true } });
  if (init?.method === "POST") {
    server.payments.push(String(init.body));
    const work = () => settle(url.href, JSON.parse(String(init.body)) as Body);
    return server.answer ? server.answer(work) : work();
  }
  const tool = Object.values(MAINNET_TOOLS).find(({ path }) => path === url.pathname)!;
  const extra = { submit: "server", receiptPublicKey: bytesToBase64(receiptKey.publicKey), recentBlockhash: base58Encode(seed(9)), lastValidBlockHeight: 1_150 };
  const required = {
    x402Version: 2, resource: { url: url.href },
    accepts: (["USDC", "SOL"] as const).map((asset) => ({ scheme: "exact", network: NETWORK_MAINNET_BRIDGE, amount: String(tool.price[asset]), asset, payTo: shop, maxTimeoutSeconds: 60, extra: { ...extra } })),
  } as unknown as PaymentRequired;
  server.terms(required);
  return Response.json(required, { status: 402 });
};

const wallet = (signTransaction: ConnectedWallet["signTransaction"] = async (bytes) => signer.signTransaction(bytes)) => ({ name: "Test wallet", address: signer.address, signTransaction: vi.fn(signTransaction) });
function run(change: Partial<MainnetOrder> = {}) {
  const stages: MainnetStage[] = [], reported: Signed[] = [];
  const order = {
    tool: "read_solana", asset: "USDC", limit: 1_000_000, authorizationKey, wallet: wallet(), ...change,
    onStage: (stage: MainnetStage) => { stages.push(stage); change.onStage?.(stage); }, onSigned: (signed: Signed) => { reported.push(signed); change.onSigned?.(signed); },
  } as MainnetOrder & { wallet: ReturnType<typeof wallet> };
  return { stages, reported, wallet: order.wallet, outcome: payOnMainnet(order) };
}
const proofOf = (outcome: Awaited<ReturnType<typeof payOnMainnet>>) => { if (outcome.kind === "settled" || !outcome.proof) throw new Error(`No proof: ${outcome.kind}`); return outcome.proof; };
const lost = () => { server.answer = (work) => { work(); throw new TypeError("Failed to fetch"); }; };

beforeEach(() => {
  server = { terms: () => undefined, receipt: () => undefined, key: receiptKey, answer: null, payments: [], landed: new Set(), requests: [] };
  stored = new Map();
  vi.stubGlobal("fetch", fakeFetch);
  vi.stubGlobal("navigator", { locks: new Locks() });
  vi.stubGlobal("window", {
    location: { origin: ORIGIN },
    localStorage: {
      get length() { return stored.size; }, key: (i: number) => [...stored.keys()][i] ?? null, getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => { stored.set(key, value); }, removeItem: (key: string) => { stored.delete(key); },
    },
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("a Mainnet payment", () => {
  it.each(["SOL", "USDC"] as const)("settles in %s, with both signatures", async (asset) => {
    const { outcome, stages, reported, wallet: used } = run({ tool: "check_wallet", address: stranger, asset, limit: MAINNET_TOOLS.check_wallet.price[asset] });
    const result = await outcome;
    if (result.kind !== "settled") throw new Error(result.reason);
    expect(stages).toEqual(ALL);
    const { payload } = (JSON.parse(server.payments[0]!) as Body).paymentPayload;
    expect(result.bought).toMatchObject({ transaction: payload.transaction, data: { slot: 7 }, receiptValid: true, receipt: { fields: { asset, amount: String(MAINNET_TOOLS.check_wallet.price[asset]), resource: `${ORIGIN}${MAINNET_TOOLS.check_wallet.path}?address=${stranger}` } } });
    expect(verifyBridgeAuthorization(payload.authorization)).toEqual({ valid: true });
    expect(result.signed).toEqual(reported);
    expect(reported.map(({ step, scheme }) => [step, scheme])).toEqual([["payment", "ML-DSA-65"], ["receipt", "ML-DSA-65"]]);
    expect(reported[0]!.signMs).toBeGreaterThan(0);
    for (const signed of reported) {
      expect(await checkSigned(signed)).toMatchObject({ valid: true });
      expect(await checkSigned(signed, true)).toMatchObject({ valid: false });
    }
    // What the wallet was shown: the transfer, the fee settings and the memo, and nothing else.
    const shown = used.signTransaction.mock.calls[0]![0];
    expect(checkBridgeInstructions(shown, { payer: signer.address, payTo: shop, asset, amount: BigInt(MAINNET_TOOLS.check_wallet.price[asset]), authorizationHash: payload.authorization.hash, computeUnitPrice: 10_000n }).ok).toBe(true);
    expect(used.signTransaction).toHaveBeenCalledTimes(1);
    expect(server.payments).toHaveLength(1);
    expect(stored.size).toBe(0);
  });

  const refusals: [string, (required: PaymentRequired) => void][] = [
    ["a higher price", (required) => { required.accepts[0]!.amount = "10001"; }],
    ["a lower price", (required) => { required.accepts[0]!.amount = "9999"; }],
    ["another URL", (required) => { required.resource!.url = "https://other.example/report"; }],
    ["another path on this site", (required) => { required.resource!.url = `${ORIGIN}${MAINNET_TOOLS.check_wallet.path}`; }],
    ["an asset that isn't offered", (required) => { required.accepts.shift(); }],
    ["another network", (required) => { required.accepts[0]!.network = "solana-edgenet-pq"; }],
    ["a second price for the asset", (required) => { required.accepts.push({ ...required.accepts[0]!, payTo: stranger }); }],
    ["a transfer that the buyer would send", (required) => { delete required.accepts[0]!.extra!.submit; }],
    ["a split", (required) => { required.accepts[0]!.scheme = "exact-split"; }],
  ];
  it.each(refusals)("signs nothing for %s", async (_, terms) => {
    server.terms = terms;
    const { outcome, reported, wallet: used } = run();
    expect(await outcome).toMatchObject({ kind: "refused", signed: [], reason: expect.stringMatching(/nothing was signed or paid/) });
    expect(reported).toEqual([]);
    expect(used.signTransaction).not.toHaveBeenCalled();
    expect(server.payments).toEqual([]);
  });

  it("signs nothing for a seller with another receipt key", async () => {
    server.terms = (required) => { required.accepts[0]!.extra!.receiptPublicKey = bytesToBase64(otherKey.publicKey); };
    const { outcome, wallet: used } = run();
    expect(await outcome).toMatchObject({ kind: "failed", signed: [] });
    expect(used.signTransaction).not.toHaveBeenCalled();
  });

  it.each([9_999, 0, -1, Number.NaN, 0.5])("asks for nothing over a limit of %s", async (limit) => {
    const { outcome, stages } = run({ limit });
    expect(await outcome).toMatchObject({ kind: "refused", signed: [], reason: expect.stringContaining("0.01 USDC") });
    expect(stages).toEqual([]);
    expect(server.requests).toEqual([]);
  });

  it.each([
    ["the page's own wallet code", new WalletError("rejected", "You declined in Test wallet. Nothing was sent.")],
    ["code 4001", Object.assign(new Error("No"), { code: 4001 })],
    ["words alone", new Error("User rejected the request.")],
  ])("says that a payment declined with %s wasn't paid", async (_, error) => {
    const { outcome, stages } = run({ wallet: wallet(() => Promise.reject(error)) });
    expect(await outcome).toMatchObject({ kind: "refused", reason: "You declined it in your wallet, so nothing was paid.", signed: [{ step: "payment" }] });
    expect(stages).toEqual(["price", "authorizing", "approving"]);
    expect(server.payments).toEqual([]);
    expect(stored.size).toBe(0);
  });

  it("doesn't call a locked wallet a refusal", async () => {
    const { outcome } = run({ wallet: wallet(() => Promise.reject(new WalletError("failed", "Test wallet didn’t finish."))) });
    expect(await outcome).toMatchObject({ kind: "failed", reason: expect.stringContaining("nothing was paid") });
  });

  it.each([["recipient", { payTo: stranger }], ["amount", { amount: 20_000n }], ["memo", { authorizationHash: "a".repeat(64) }]] as const)("doesn't send a transaction whose %s the wallet changed", async (_, change) => {
    const altered = wallet(async () => signer.signTransaction(buildBridgeTransaction({ payer: signer.address, payTo: shop, asset: "USDC", amount: 10_000n, authorizationHash: "0".repeat(64), recentBlockhash: base58Encode(seed(9)), ...change })));
    const { outcome } = run({ wallet: altered });
    expect(await outcome).toMatchObject({ kind: "refused", reason: expect.stringContaining("wasn’t sent") });
    expect(server.payments).toEqual([]);
    expect(stored.size).toBe(0);
  });

  it("doesn't send a transaction that isn't signed", async () => {
    const { outcome } = run({ wallet: wallet(async (bytes) => bytes) });
    expect(await outcome).toMatchObject({ kind: "failed", reason: expect.stringContaining("didn’t sign") });
    expect(server.payments).toEqual([]);
  });

  it("believes PQ402 when it says that nothing was paid", async () => {
    server.answer = () => Response.json({ ok: false, error: "insufficient_funds", message: "The wallet doesn’t have enough USDC. Nothing was paid.", charged: false }, { status: 402 });
    const { outcome } = run();
    expect(await outcome).toMatchObject({ kind: "failed", reason: "The wallet doesn’t have enough USDC. Nothing was paid." });
    expect(stored.size).toBe(0);
  });

  it.each([
    ["charged: unknown", () => Response.json({ error: "transaction_not_finalized", charged: "unknown" }, { status: 402 })],
    ["no word on it", () => Response.json({ error: "x" }, { status: 400 })],
    ["a proxy's page", () => new Response("<html>", { status: 502 })],
    ["a success without a receipt", () => Response.json({ ok: true, result: {} })],
  ])("doesn't know the result after %s, and doesn't send it again", async (_, answer) => {
    server.answer = answer;
    const outcome = await run().outcome;
    expect(outcome.kind).toBe("unknown");
    expect(server.payments).toHaveLength(1);
    expect(pendingPayments()).toEqual([proofOf(outcome)]);
  });

  it.each([
    ["transaction", { transaction: base58Encode(new Uint8Array(64).fill(3)) }], ["amount", { amount: "1" }], ["URL", { resource: `${ORIGIN}/other` }],
    ["authorization", { authorizationHash: "b".repeat(64) }], ["asset", { asset: "SOL" }], ["payer", { payer: stranger }],
  ])("doesn't accept a receipt for another %s", async (_, change) => {
    server.receipt = (fields) => { Object.assign(fields, change); };
    const { outcome, reported } = run();
    expect(await outcome).toMatchObject({ kind: "unknown", reason: expect.stringContaining("receipt") });
    expect(reported.map(({ step }) => step)).toEqual(["payment"]);
    expect(stored.size).toBe(1);
  });

  it("doesn't accept a receipt by another key", async () => {
    server.key = otherKey;
    expect(await run().outcome).toMatchObject({ kind: "unknown" });
  });
});

describe("a lost answer", () => {
  it("is claimed with the identical payment, and lands once", async () => {
    lost();
    const { outcome, wallet: used } = run();
    const first = await outcome;
    expect(first).toMatchObject({ kind: "unknown", signed: [{ step: "payment" }] });
    // As after a reload: only what the tab kept.
    const [proof] = pendingPayments();
    expect(proof).toEqual(proofOf(first));
    server.answer = null;
    const stages: MainnetStage[] = [];
    const result = await resumePayment(proof!, (stage) => stages.push(stage));
    expect(result).toMatchObject({ kind: "settled", bought: { transaction: proof!.transaction, receiptValid: true }, signed: [{ step: "payment", signMs: proof!.signMs }, { step: "receipt" }] });
    expect(stages).toEqual(["settling", "receipt"]);
    expect(server.payments[1]).toBe(server.payments[0]);
    expect(server.landed.size).toBe(1);
    expect(used.signTransaction).toHaveBeenCalledTimes(1);
    expect(stored.size).toBe(0);
  });

  it("keeps no secret key", async () => {
    lost();
    await run().outcome;
    const text = [...stored.values()].join();
    const { secretKey } = authorizationKey;
    for (const secret of [secretKey, secretKey.slice(0, 48), seed(31), seed(23)]) {
      expect(text).not.toContain(bytesToBase64(secret).replace(/=+$/, ""));
      expect(text).not.toContain(Buffer.from(secret).toString("hex"));
      expect(text).not.toContain(base58Encode(secret));
    }
    expect(base64ToBytes((JSON.parse(text) as { receiptKey: string }).receiptKey)).toEqual(receiptKey.publicKey);
  });

  it("blocks a new payment for the same thing, not for another", async () => {
    lost();
    const first = await run().outcome;
    server.answer = null;
    const second = run({ asset: "SOL" });
    expect(await second.outcome).toMatchObject({ kind: "refused", proof: proofOf(first) });
    expect(second.wallet.signTransaction).not.toHaveBeenCalled();
    expect(await run({ tool: "check_wallet", address: stranger }).outcome).toMatchObject({ kind: "settled" });
  });

  it("stays unknown while the server is busy, and ends when it says that nothing landed", async () => {
    lost();
    const proof = proofOf(await run().outcome);
    // These say that the request cost nothing, not that the first one did.
    for (const status of [429, 503]) {
      server.answer = () => Response.json({ error: "busy", charged: false }, { status });
      expect(await resumePayment(proof)).toMatchObject({ kind: "unknown" });
      expect(stored.size).toBe(1);
    }
    // Without the transaction's name it is about this request alone.
    server.answer = () => Response.json({ error: "payment_expired", charged: false }, { status: 409 });
    expect(await resumePayment(proof)).toMatchObject({ kind: "unknown" });
    server.answer = () => Response.json({ error: "payment_expired", message: "It didn’t land and no longer can.", charged: false, transaction: proof.transaction }, { status: 402 });
    expect(await resumePayment(proof)).toMatchObject({ kind: "failed", reason: "It didn’t land and no longer can." });
    expect(stored.size).toBe(0);
  });

  it("never sends a saved payment to another address", async () => {
    lost();
    const proof = proofOf(await run().outcome);
    const before = server.requests.length;
    expect(await resumePayment({ ...proof, url: "https://other.example/" })).toMatchObject({ kind: "unknown" });
    expect(server.requests).toHaveLength(before);
  });

  it("asks for nothing when the browser blocks storage", async () => {
    vi.stubGlobal("window", { location: { origin: ORIGIN }, get localStorage(): Storage { throw new Error("blocked"); } });
    const { outcome, wallet: used } = run();
    expect(await outcome).toMatchObject({ kind: "refused", reason: expect.stringContaining("nothing was paid") });
    expect(used.signTransaction).not.toHaveBeenCalled();
    expect(server.requests).toEqual([]);
  });

  it("doesn't wait forever for the rest of an answer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    server.answer = (work) => new Response(new ReadableStream(), { headers: work().headers });
    const { outcome, stages } = run();
    for (let i = 0; i < 100 && !stages.includes("receipt"); i += 1) await vi.advanceTimersByTimeAsync(100);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(await outcome).toMatchObject({ kind: "unknown" });
    expect(stored.size).toBe(1);
  });
});

describe("what a wallet adds", () => {
  /** Puts one more instruction at the end, of a program with no accounts. */
  const adding = (program: string, data: Uint8Array = Uint8Array.of(1)) => wallet(async (bytes) => {
    const keys = bytes[68]!, end = 69 + 32 * keys, blockhash = bytes.slice(end, end + 32), rest = bytes.slice(end + 33);
    const known = Array.from({ length: keys }, (_, i) => base58Encode(bytes.subarray(69 + 32 * i, 101 + 32 * i))).indexOf(program);
    const extra = known < 0 ? [...base58Decode(program)] : [];
    return signer.signTransaction(Uint8Array.from([...bytes.slice(0, 67), bytes[67]! + (known < 0 ? 1 : 0), keys + (known < 0 ? 1 : 0), ...bytes.slice(69, end), ...extra, ...blockhash, bytes[end + 32]! + 1, ...rest, known < 0 ? keys : known, 0, data.length, ...data]));
  });
  it.each([["Lighthouse", "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95"], ["a heap size", "ComputeBudget111111111111111111111111111111", Uint8Array.of(1, 0, 0, 4, 0)]] as const)("sends the payment with %s", async (_, program, data?: Uint8Array) => {
    expect(await run({ wallet: adding(program, data) }).outcome).toMatchObject({ kind: "settled" });
  });
  it.each([["the System program", "11111111111111111111111111111111"], ["the Token program", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"], ["an unknown program", "So11111111111111111111111111111111111111112"]])("refuses %s", async (_, program) => {
    for (const asset of ["SOL", "USDC"] as const) expect(await run({ asset, wallet: adding(program) }).outcome).toMatchObject({ kind: "refused", reason: expect.stringContaining("wasn’t sent") });
    expect(server.payments).toEqual([]);
    expect(stored.size).toBe(0);
  });
});

describe("the network fee", () => {
  /** The unit limit stays at 100,000, so 10,000,000 millionths of a lamport for each unit is exactly the cap. */
  const priced = (price: bigint) => wallet(async (bytes) => {
    const raised = bytes.slice(), at = Buffer.from(raised).indexOf(Buffer.from([9, 3, 0x10, 0x27, 0, 0, 0, 0, 0, 0]));
    new DataView(raised.buffer).setBigUint64(at + 2, price, true);
    return signer.signTransaction(raised);
  });
  it("can go up to the cap", async () => { expect(await run({ wallet: priced(10_000_000n) }).outcome).toMatchObject({ kind: "settled" }); });
  it("can't go above it, and nothing is paid", async () => {
    expect(await run({ wallet: priced(10_000_001n) }).outcome).toMatchObject({ kind: "refused", reason: expect.stringMatching(/above 0\.001 SOL.*nothing was paid/) });
    expect(server.payments).toEqual([]);
    expect(stored.size).toBe(0);
  });
});

describe("several tabs", () => {
  /** Both wallets have the payment open when the first one approves. */
  const both = async () => {
    const approvals: (() => void)[] = [];
    const slow = () => wallet((bytes) => new Promise((resolve) => { approvals.push(() => resolve(signer.signTransaction(bytes))); }));
    const outcomes = [run({ wallet: slow() }).outcome, run({ wallet: slow() }).outcome];
    await vi.waitFor(() => { expect(approvals).toHaveLength(2); });
    approvals.forEach((approve) => approve());
    return Promise.all(outcomes);
  };
  it("pay once with locks", async () => {
    vi.stubGlobal("navigator", { locks: new Locks() });
    expect((await both()).map(({ kind }) => kind).sort()).toEqual(["refused", "settled"]);
    expect(server.landed.size).toBe(1);
  });
  it("never pay twice without locks", async () => {
    vi.stubGlobal("navigator", {});
    expect((await both()).filter(({ kind }) => kind === "settled").length).toBeLessThanOrEqual(1);
    expect(server.landed.size).toBeLessThanOrEqual(1);
    expect(stored.size).toBe(0);
    expect(await run().outcome).toMatchObject({ kind: "settled" });
  });
  it("sends nothing when another tab has paid while the wallet was asking", async () => {
    let approve = () => {};
    const slow = wallet((bytes) => new Promise((resolve) => { approve = () => resolve(signer.signTransaction(bytes)); }));
    const waiting = run({ wallet: slow });
    await vi.waitFor(() => { expect(slow.signTransaction).toHaveBeenCalled(); });
    lost();
    const first = await run().outcome;
    approve();
    expect(await waiting.outcome).toMatchObject({ kind: "refused", proof: proofOf(first) });
    expect(server.payments).toHaveLength(1);
  });
});

it("names the transaction once the wallet has signed, before it is sent", async () => {
  const seen: [string, number][] = [];
  const result = await run({ onTransaction: (id) => { seen.push([id, server.payments.length]); } }).outcome;
  expect(result).toMatchObject({ kind: "settled", bought: { transaction: seen[0]![0] } });
  expect(seen).toEqual([[seen[0]![0], 0]]);
});

describe("a payment that the visitor stops", () => {
  it.each(ALL)("at %s", async (at) => {
    const stop = new AbortController();
    const { outcome, stages, wallet: used } = run({ signal: stop.signal, onStage: (stage) => { if (stage === at) stop.abort(); } });
    const result = await outcome;
    expect(stages.at(-1)).toBe(at);
    if (at === "receipt") {
      expect(result).toMatchObject({ kind: "unknown", reason: expect.not.stringMatching(/nothing was paid/i) });
      expect(pendingPayments()).toEqual([proofOf(result)]);
    } else {
      expect(result).toMatchObject({ kind: "refused", reason: expect.stringContaining("nothing was paid") });
      // The last moment is after the wallet has signed and before anything is sent.
      expect(used.signTransaction).toHaveBeenCalledTimes(at === "settling" ? 1 : 0);
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(server.payments).toEqual([]);
      expect(stored.size).toBe(0);
    }
  });

  it("before it starts", async () => {
    expect(await run({ signal: AbortSignal.abort() }).outcome).toMatchObject({ kind: "refused" });
    expect(server.requests).toEqual([]);
  });

  it("while the wallet is asking, and never sends what the wallet signs later", async () => {
    const stop = new AbortController();
    let approve = () => {};
    const slow = wallet((bytes) => new Promise((resolve) => { approve = () => resolve(signer.signTransaction(bytes)); }));
    const { outcome } = run({ signal: stop.signal, wallet: slow });
    await vi.waitFor(() => { expect(slow.signTransaction).toHaveBeenCalled(); });
    stop.abort();
    expect(await outcome).toMatchObject({ kind: "refused" });
    approve();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(server.payments).toEqual([]);
  });

  it("while it settles, without losing the way to claim it", async () => {
    const stop = new AbortController();
    server.answer = () => new Promise(() => undefined);
    const { outcome } = run({ signal: stop.signal });
    await vi.waitFor(() => { expect(server.payments).toHaveLength(1); });
    stop.abort();
    const proof = proofOf(await outcome);
    server.answer = null;
    // Another payment for the same thing waits while the first request may still be at work, and no longer than that.
    expect(await run().outcome).toMatchObject({ kind: "refused" });
    expect(await resumePayment(proof)).toMatchObject({ kind: "settled" });
    expect(server.landed.size).toBe(1);
    expect(await run().outcome).toMatchObject({ kind: "settled" });
  });
});

it("ignores a page whose reports throw", async () => {
  const fail = () => { throw new Error("The page broke"); };
  expect(await run({ onStage: fail, onSigned: fail }).outcome).toMatchObject({ kind: "settled" });
});

it("pays nothing when PQ402 can't be reached", async () => {
  vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
  expect(await run().outcome).toMatchObject({ kind: "failed", reason: expect.stringContaining("nothing was paid") });
});

it("offers Mainnet only when the server clearly says so, and only in assets that it knows", async () => {
  const cases: [body: unknown, status: number, assets: string[]][] = [
    [{ available: true, assets: ["SOL"] }, 200, ["SOL"]], [{ available: true, assets: ["USDC", "BTC", 7, "SOL", "SOL"] }, 200, ["SOL", "USDC"]], [{ available: true, assets: ["BTC"] }, 200, []],
    [{ available: true, assets: [] }, 200, []], [{ available: true }, 200, []], [{ available: true, assets: "SOL" }, 200, []], [{ available: false, assets: ["SOL"] }, 200, []],
    [{ available: "yes", assets: ["SOL"] }, 200, []], [null, 200, []], [{ available: true, assets: ["SOL"] }, 503, []],
  ];
  for (const [body, status, assets] of cases) {
    vi.stubGlobal("fetch", async () => Response.json(body, { status }));
    expect(await mainnetStatus()).toEqual({ available: assets.length > 0, assets });
    expect(await mainnetAvailable()).toBe(assets.length > 0);
  }
  vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
  expect(await mainnetAvailable()).toBe(false);
});
