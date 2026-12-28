import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  base58Decode, base58Encode, buildBridgeTransaction, bytesToBase64, deriveMlDsa65Keypair, NETWORK_MAINNET_BRIDGE, prepareBridgePayment, usdcAccount, type PreparedBridgePayment, type SignedBridgeAuthorization,
} from "@pq402xyz/sdk";
import { MAINNET_TOOLS, type ConnectedWallet } from "../src/lib/agent-chat-rules";
import { createChatEngine } from "../src/lib/agent-chat-client";
import { payOnMainnet, pendingPayments, resumePayment, type MainnetOrder } from "../src/lib/agent-mainnet-client";
import { forgetAvailability } from "../src/lib/agent-mainnet";
import { forgetTestNetwork, testNetwork } from "../src/lib/test-network";
import { RpcError } from "@pq402xyz/sdk";
import { forgetRecipients } from "../src/lib/pay-chain";
import { authorizationKey, buyer, ORIGIN, otherBuyer, receiptKey, refuseSend, resetWorld, shop, stubRedis, third, world, type FakeRedis } from "./pay-helpers";

/** Attacks on the Mainnet path: the real browser code against the real routes. Mainnet, the store and the lookups are stand-ins, and every key is a throwaway. */
const lookup = vi.hoisted(() => ({ count: 0, wait: null as null | (() => Promise<void>), hold: null as null | Promise<void> }));
vi.mock("../src/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
vi.mock("@/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
vi.mock("../src/lib/paid-snapshot", () => ({ snapshot: async () => { lookup.count += 1; const wait = lookup.wait; lookup.wait = null; await wait?.(); await lookup.hold; return { slot: 7 }; } }));

const { GET } = await import("../src/app/api/v1/paid/mainnet/solana-snapshot/route");
const URL_ = `${ORIGIN}${MAINNET_TOOLS.read_solana.path}`;
const PRICE = MAINNET_TOOLS.read_solana.price.SOL;

let redis: FakeRedis;
let session: Map<string, string>, local: Map<string, string>;
let storageBlocked: boolean;
/** What happens to the answer to a payment on its way back. */
let onAnswer: (response: Response) => Promise<Response> | Response;
/** Runs instead of waiting for the server. */
let dropAtOnce: boolean;
let served: Promise<Response>[];

const storage = (data: () => Map<string, string>) => ({
  get length() { return data().size; }, key: (i: number) => [...data().keys()][i] ?? null, getItem: (key: string) => data().get(key) ?? null,
  setItem: (key: string, value: string) => { if (storageBlocked) throw new Error("QuotaExceededError"); data().set(key, value); }, removeItem: (key: string) => { data().delete(key); },
});
/** Another tab, or the site opened again after its tab was closed. What a browser shares between tabs stays. */
const newTab = () => { session = new Map(); };
const lose = () => { throw new TypeError("Failed to fetch"); };
/** The browser's locks, as far as they are used. New for each test, so that a payment left open in one can't hold up the next. */
class Locks {
  private held = new Set<string>();
  async request(name: string, _: object, run: (lock: object | null) => unknown) {
    if (this.held.has(name)) return run(null);
    this.held.add(name);
    try { return await run({ name }); } finally { this.held.delete(name); }
  }
}
const settled = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

beforeEach(() => {
  resetWorld();
  redis = stubRedis();
  forgetAvailability();
  vi.stubEnv("PQ402_AGENT_PAY_TO", shop);
  session = new Map(); local = new Map(); storageBlocked = false; onAnswer = (response) => response; dropAtOnce = false; served = [];
  Object.assign(lookup, { count: 0, wait: null, hold: null });
  vi.stubGlobal("navigator", { locks: new Locks() });
  const store = fetch;
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    if (String(input).startsWith("https://redis.example")) return store(input, init);
    const url = new URL(String(input), ORIGIN);
    if (url.pathname === "/api/v1/status") return Response.json({ receiptPublicKey: bytesToBase64(world.facilitator.keys.mldsa65.publicKey), modes: [NETWORK_MAINNET_BRIDGE], replayProtection: { ready: true } });
    if (url.pathname !== MAINNET_TOOLS.read_solana.path) return Response.json({ available: false });
    const work = GET(new Request(url, { method: init?.method, headers: init?.headers, body: init?.body }));
    if (init?.method !== "POST") return work;
    served.push(work);
    if (dropAtOnce) { dropAtOnce = false; await settled(); return lose(); }
    return onAnswer(await work);
  });
  vi.stubGlobal("window", { location: { origin: ORIGIN }, get sessionStorage() { return storage(() => session); }, get localStorage() { return storage(() => local); } });
});

const walletOf = (signTransaction: ConnectedWallet["signTransaction"] = async (bytes) => buyer.signTransaction(bytes)) => ({ name: "Test wallet", address: buyer.address, signTransaction: vi.fn(signTransaction) });
const pay = (change: Partial<MainnetOrder> = {}) => payOnMainnet({ tool: "read_solana", asset: "SOL", limit: PRICE, authorizationKey, wallet: walletOf(), ...change });
const transfers = () => world.mainnet.landed.size;

describe("a payment that was sent can always be claimed", () => {
  it("ATTACK reload after the visitor stopped waiting: the answer that came later doesn't delete the only proof", async () => {
    const stop = new AbortController();
    let release = () => undefined as void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    onAnswer = async (response) => { stop.abort(); await held; return response; };
    expect(await pay({ signal: stop.signal })).toMatchObject({ kind: "unknown" });
    expect(pendingPayments()).toHaveLength(1);
    release();
    await settled(); await settled();
    expect(transfers()).toBe(1);
    // The page said "check it before you pay again", and nobody has seen the result. So a reload still has to find it.
    expect(pendingPayments()).toHaveLength(1);
  });

  it("ATTACK closed tab: a payment with a lost answer can be claimed when the site is opened again", async () => {
    onAnswer = lose;
    expect(await pay()).toMatchObject({ kind: "unknown" });
    expect(transfers()).toBe(1);
    newTab();
    expect(pendingPayments()).toHaveLength(1);
  });

  it("ATTACK two tabs: a second tab doesn't pay again for what the first one has paid and not received", async () => {
    onAnswer = lose;
    expect(await pay()).toMatchObject({ kind: "unknown" });
    newTab();
    onAnswer = (response) => response;
    await pay();
    expect(transfers()).toBe(1);
  });

  it("ATTACK blocked storage: nothing is sent when its proof can't be kept", async () => {
    storageBlocked = true;
    onAnswer = lose;
    await pay();
    expect([transfers(), pendingPayments().length]).not.toEqual([1, 0]);
  });
});

describe("nobody is told that nothing was paid while a payment can still go out", () => {
  it.each(["BlockhashNotFound", { InstructionError: [2, { Custom: 1 }] }])("ATTACK claim during the lookup: %j from one RPC server while the first request goes on", async (error) => {
    let release = () => undefined as void;
    lookup.wait = () => new Promise<void>((resolve) => { release = resolve; });
    dropAtOnce = true;
    expect(await pay()).toMatchObject({ kind: "unknown" });
    expect(transfers()).toBe(0);
    // The page asks again after 5 seconds, or the visitor reloads and checks. This request is answered by a server that lags.
    world.mainnet.simulated = error;
    const claimed = await resumePayment(pendingPayments()[0]!);
    world.mainnet.simulated = null;
    release();
    const first = await served[0]!;
    const paid = transfers();
    expect({ said: claimed.kind, paid, status: first.status }).not.toEqual({ said: "failed", paid: 1, status: 200 });
  });
});

describe("receipts need a key that outlives the server", () => {
  it("ATTACK Mainnet isn't offered with a temporary receipt key", async () => {
    Object.assign(world.facilitator.keys, { ephemeral: true });
    const { assets = [], ...status } = (await (await GET(new Request(`${URL_}?status`))).json()) as { available: boolean; assets?: unknown[] };
    expect([status, assets]).toEqual([{ available: false }, []]);
    expect((await GET(new Request(URL_))).status).toBe(503);
  });
  it("shows what a temporary key costs: after a restart the payment never verifies", async () => {
    world.mainnet.onSend = (_, land) => { land({ level: "confirmed" }); world.mainnet.down = () => true; };
    expect(await pay()).toMatchObject({ kind: "unknown" });
    world.mainnet.down = null;
    for (const one of world.mainnet.landed.values()) one.level = "finalized";
    const proof = pendingPayments()[0]!;
    Object.assign(world.facilitator.keys, { mldsa65: deriveMlDsa65Keypair(new Uint8Array(32).fill(99)) });
    for (let i = 0; i < 2; i += 1) expect(await resumePayment(proof)).toMatchObject({ kind: "unknown", reason: expect.stringMatching(/receipt/) });
    Object.assign(world.facilitator.keys, { mldsa65: receiptKey });
  });
});

describe("the saved proof that all tabs share", () => {
  it.each([["with locks", true], ["without locks", false]])("ATTACK two tabs approve the same purchase at once, %s: at most one is sent", async (_, locks) => {
    if (!locks) vi.stubGlobal("navigator", {});
    const outcomes = await Promise.all([pay(), pay(), pay()]);
    expect(transfers()).toBeLessThanOrEqual(1);
    expect(outcomes.filter(({ kind }) => kind === "settled")).toHaveLength(transfers());
    if (locks) expect(transfers()).toBe(1);
    expect(pendingPayments()).toEqual([]);
  });
  it("ATTACK a second tab claims while the first still waits: one transfer, and both get the result", async () => {
    let release = () => undefined as void;
    lookup.wait = () => new Promise<void>((resolve) => { release = resolve; });
    const first = pay();
    await vi.waitFor(() => expect(lookup.count).toBe(1));
    const second = resumePayment(pendingPayments()[0]!);
    await vi.waitFor(() => expect(lookup.count).toBe(2));
    release();
    expect((await Promise.all([first, second])).map(({ kind }) => kind)).toEqual(["settled", "settled"]);
    expect([transfers(), pendingPayments()]).toEqual([1, []]);
  });
  it("ATTACK the site's data is cleared while the payment is on its way: a refusal of it isn't taken as final by the page", async () => {
    world.mainnet.simulated = "BlockhashNotFound";
    onAnswer = (response) => { local.clear(); return response; };
    expect(await pay()).toMatchObject({ kind: "unknown", proof: { asset: "SOL" } });
  });
  it("ATTACK a request that never arrived: once its blockhash has expired, a check ends it and the visitor can buy again", async () => {
    const real = fetch;
    let cut = true;
    vi.stubGlobal("fetch", (input: string | URL, init?: RequestInit) => (cut && init?.method === "POST" && !String(input).startsWith("https://redis") ? Promise.reject(new TypeError("Failed to fetch")) : real(input, init)));
    expect(await pay()).toMatchObject({ kind: "unknown" });
    cut = false;
    world.mainnet.height += 400;
    const proof = pendingPayments()[0]!;
    expect(await resumePayment(proof)).toMatchObject({ kind: "failed" });
    expect([world.mainnet.sent, pendingPayments()]).toEqual([[], []]);
  });
});

/** The payment, and one more transfer to a stranger in the same transaction. */
function withTip(bytes: Uint8Array, tip: bigint): Uint8Array {
  const accounts = bytes[68]!, at = 69 + 32 * accounts;
  const hash = /pq402:([0-9a-f]{64})/.exec(Buffer.from(bytes).toString("latin1"))![1]!;
  return buildBridgeTransaction({
    payer: buyer.address, payTo: shop, asset: "SOL", amount: BigInt(PRICE) + tip, authorizationHash: hash, recentBlockhash: base58Encode(bytes.subarray(at, at + 32)), computeUnitPrice: 10_000n,
    splits: [{ payTo: shop, amount: BigInt(PRICE) }, { payTo: third, amount: tip }],
  });
}

describe("the wallet", () => {
  it("ATTACK returns the payment plus a transfer to a stranger: it isn't sent", async () => {
    const result = await pay({ wallet: walletOf(async (bytes) => buyer.signTransaction(withTip(bytes, 1_000_000_000n))) });
    expect({ kind: result.kind, sent: transfers() }).toEqual({ kind: "refused", sent: 0 });
  });
  it("ATTACK raises the network fee to about 1 SOL: it isn't sent", async () => {
    const result = await pay({ wallet: walletOf(async (bytes) => {
      const raised = bytes.slice();
      // SetComputeUnitPrice: 9 bytes of data, the first is 3. The price is in millionths of a lamport for each of 100,000 units.
      const at = Buffer.from(raised).indexOf(Buffer.from([9, 3, 0x10, 0x27, 0, 0, 0, 0, 0, 0]));
      expect(at).toBeGreaterThan(0);
      new DataView(raised.buffer, raised.byteOffset).setBigUint64(at + 2, 10_000_000_000n, true);
      return buyer.signTransaction(raised);
    }) });
    expect({ kind: result.kind, sent: transfers() }).toEqual({ kind: "refused", sent: 0 });
  });
  it("ATTACK sends the shown amount to a stranger instead: it isn't sent", async () => {
    const result = await pay({ wallet: walletOf(async (bytes) => {
      const changed = bytes.slice();
      const at = Buffer.from(changed).indexOf(Buffer.from(base58Decode(shop)));
      changed.set(base58Decode(third), at);
      return buyer.signTransaction(changed);
    }) });
    expect({ kind: result.kind, sent: transfers() }).toEqual({ kind: "refused", sent: 0 });
  });
  it("switches account while it is asked: nothing is sent", async () => {
    expect(await pay({ wallet: walletOf(async (bytes) => otherBuyer.signTransaction(bytes)) })).toMatchObject({ kind: expect.stringMatching(/refused|failed/) });
    expect([world.mainnet.sent, pendingPayments()]).toEqual([[], []]);
  });
  it("answers after the visitor stopped: nothing is sent, and a new payment is the only one", async () => {
    const stop = new AbortController();
    let approve = () => undefined as void;
    const waiting = new Promise<void>((resolve) => { approve = resolve; });
    const asked = walletOf(async (bytes) => { stop.abort(); await waiting; return buyer.signTransaction(bytes); });
    expect(await pay({ signal: stop.signal, wallet: asked })).toMatchObject({ kind: "refused" });
    expect(await pay()).toMatchObject({ kind: "settled" });
    approve();
    await settled();
    expect(world.mainnet.sent).toHaveLength(1);
  });
  it("takes longer than the blockhash lives: nothing is paid and the page says so", async () => {
    expect(await pay({ wallet: walletOf(async (bytes) => { world.mainnet.height += 400; return buyer.signTransaction(bytes); }) })).toMatchObject({ kind: "failed" });
    expect([world.mainnet.sent, pendingPayments()]).toEqual([[], []]);
  });
  it("would fall below the rent minimum: nothing is paid", async () => {
    world.mainnet.simulated = { InsufficientFundsForRent: { account_index: 0 } };
    expect(await pay()).toMatchObject({ kind: "failed" });
    expect([world.mainnet.sent, lookup.count]).toEqual([[], 0]);
  });
});

describe("the conversation", () => {
  const start = async () => {
    const engine = createChatEngine();
    const real = fetch;
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => (String(input).includes("?status") ? Response.json({ available: true, assets: ["SOL"] }) : String(input).includes("/agent/chat") ? Response.json({ available: false }) : real(input, init)));
    engine.start();
    await vi.waitFor(() => expect(engine.getState().network).toBe("mainnet"));
    return engine;
  };
  const task = { id: "s", label: "Snapshot", name: "read_solana" as const, input: {} };
  const payments = (engine: ReturnType<typeof createChatEngine>) => engine.getState().entries.flatMap((entry) => (entry.kind === "payment" ? [entry.payment.state] : []));

  it("reset while the payment is on its way: it stays, blocks a second one, and can be claimed", async () => {
    const engine = await start();
    engine.setWallet(walletOf());
    let release = () => undefined as void;
    onAnswer = async (response) => { await new Promise<void>((resolve) => { release = resolve; }); return response; };
    const running = engine.run(task);
    await vi.waitFor(() => expect(transfers()).toBe(1));
    engine.reset();
    await running;
    expect(payments(engine)).toEqual(["unknown"]);
    onAnswer = (response) => response;
    await engine.run(task);
    expect([transfers(), payments(engine)]).toEqual([1, ["unknown", "refused"]]);
    await engine.resume(engine.getState().entries.find((entry) => entry.kind === "payment")!.id);
    expect(payments(engine)[0]).toBe("settled");
    expect(transfers()).toBe(1);
    release();
  });
  it("ATTACK lost answer: the open payment names its transaction, so the visitor can look it up", async () => {
    const engine = await start();
    engine.setWallet(walletOf());
    let release = () => undefined as void;
    onAnswer = async (response) => { await new Promise<void>((resolve) => { release = resolve; }); return response; };
    const running = engine.run(task);
    await vi.waitFor(() => expect(transfers()).toBe(1));
    engine.reset();
    await running;
    release();
    expect(payments(engine)).toEqual(["unknown"]);
    expect(JSON.stringify(engine.getState().entries)).toContain([...world.mainnet.landed.keys()][0]);
  });
  it("a wallet change before the payment is sent stops it, and the new wallet isn't asked", async () => {
    const engine = await start();
    const second = { ...walletOf(async (bytes) => otherBuyer.signTransaction(bytes)), address: otherBuyer.address };
    engine.setWallet(walletOf(async (bytes) => { engine.setWallet(second); return buyer.signTransaction(bytes); }));
    await engine.run(task);
    expect(second.signTransaction).not.toHaveBeenCalled();
    expect([transfers(), payments(engine)]).toEqual([0, ["refused"]]);
  });
});

describe("the server", () => {
  const sign = async (wallet = buyer): Promise<PreparedBridgePayment> => prepareBridgePayment(URL_, await GET(new Request(URL_)), { wallet, authorizationKey, maxLamports: 10n ** 9n, fetch: ((url: string) => fetch(url)) as typeof fetch });
  const offer = async (payment: PreparedBridgePayment, payload: object = {}, ip = "1.1.1.1") => {
    const response = await GET(new Request(URL_, { method: "POST", headers: { "x-forwarded-for": ip }, body: JSON.stringify({ paymentPayload: { ...payment.payload, payload: { ...payment.payload.payload, ...payload } } }) }));
    return { ...((await response.json()) as Record<string, unknown>), status: response.status };
  };
  it("gives no data for a transfer that isn't final, was undone or failed", async () => {
    const payment = await sign();
    world.mainnet.onSend = (_, land) => { land({ level: "processed" }); world.mainnet.down = () => true; };
    expect(await offer(payment)).not.toHaveProperty("result");
    world.mainnet.down = null; world.mainnet.onSend = () => undefined; world.mainnet.landed.clear(); world.mainnet.height += 400;
    const answer = await offer(payment);
    expect(answer).toMatchObject({ status: 402, charged: false });
    expect(answer).not.toHaveProperty("result");
  });
  it("gives a stranger with the public transaction nothing, even with a valid authorization of their own", async () => {
    const payment = await sign(), stranger = await sign(otherBuyer);
    expect((await offer(payment)).status).toBe(200);
    const { authorization } = stranger.payload.payload as unknown as { authorization: SignedBridgeAuthorization };
    for (const more of [{}, { signedTransaction: undefined }]) {
      const answer = await offer(payment, { authorization, ...more });
      expect(answer.status).toBe(402);
      expect(answer).not.toHaveProperty("result");
    }
  });
  it("spends a bounded number of RPC calls on wallets without money, and no lookup", async () => {
    const payment = await sign();
    let calls = 0;
    world.mainnet.down = () => { calls += 1; return false; };
    world.mainnet.simulated = "AccountNotFound";
    for (let i = 0; i < 100; i += 1) await offer(payment);
    expect(calls).toBeLessThanOrEqual(60 * 4);
    expect(lookup.count).toBe(0);
  });
  const signUsdc = async () => prepareBridgePayment(URL_, await GET(new Request(URL_)), { wallet: buyer, authorizationKey, maxUsdc: 10n ** 9n, fetch: ((url: string) => fetch(url)) as typeof fetch });
  it("ATTACK an asset that isn't offered: the wallet isn't asked, and a payment signed for it before isn't sent", async () => {
    const early = await signUsdc();
    world.mainnet.missingAccounts.add(usdcAccount(shop));
    forgetRecipients(); forgetAvailability();
    expect(await (await GET(new Request(`${URL_}?status`))).json()).toEqual({ available: true, assets: ["SOL"] });
    const wallet = walletOf();
    expect(await pay({ asset: "USDC", limit: 1_000_000, wallet })).toMatchObject({ kind: "refused", signed: [] });
    expect(wallet.signTransaction).not.toHaveBeenCalled();
    expect(await offer(early)).toMatchObject({ status: 402, error: "asset_mismatch", charged: false });
    expect([world.mainnet.sent, lookup.count]).toEqual([[], 0]);
    // The buyer sent it all the same. The money has moved, so it counts.
    world.mainnet.land(early.signedTransaction);
    expect(await offer(early)).not.toHaveProperty("charged", false);
  });
  it("ATTACK the asset is withdrawn while the wallet is asked: nothing is sent, and SOL can be used", async () => {
    const withdrawn = await pay({ asset: "USDC", limit: 1_000_000, wallet: walletOf(async (bytes) => { world.mainnet.missingAccounts.add(usdcAccount(shop)); forgetRecipients(); forgetAvailability(); return buyer.signTransaction(bytes); }) });
    expect(withdrawn).toMatchObject({ kind: "failed" });
    expect([world.mainnet.sent, pendingPayments()]).toEqual([[], []]);
    expect(await pay()).toMatchObject({ kind: "settled" });
  });
  it("writes the payment down before it is sent, so a crash right after can be finished", async () => {
    const payment = await sign();
    let stored = false;
    world.mainnet.onSend = (id, land) => { stored = [...redis.data.keys()].some((key) => key.includes(id) && key.includes("attempt")); land(); };
    await offer(payment);
    expect(stored).toBe(true);
  });
  it("ATTACK one unpaid payment, sent 120 times at once from six addresses, doesn't stop everybody else from buying", async () => {
    const payment = await sign(), honest = await sign(otherBuyer);
    let release = () => undefined as void;
    lookup.hold = new Promise<void>((resolve) => { release = resolve; });
    // The attacker moves the money away while the data is being made, so not even one transfer goes through.
    world.mainnet.onSend = () => refuseSend("insufficient lamports");
    const flood = Array.from({ length: 120 }, (_, i) => offer(payment, {}, `2.2.2.${i % 6}`));
    await vi.waitFor(() => expect(lookup.count).toBeGreaterThan(0));
    await settled(); await settled();
    release();
    await Promise.all(flood);
    lookup.hold = null; world.mainnet.onSend = null;
    expect(transfers()).toBe(0);
    expect(await offer(honest, {}, "9.9.9.9")).toMatchObject({ status: 200 });
  });
  it("counts a payment once, limits each payer, and lets no copy past a limit", async () => {
    // Waiting for finality takes no time here.
    const real = setTimeout;
    vi.stubGlobal("setTimeout", ((run: () => void, ms = 0) => real(run, Math.min(ms, ms > 4_000 ? ms : 1))) as unknown as typeof setTimeout);
    const now = Math.floor(Date.now() / 60_000) * 60_000;
    vi.spyOn(Date, "now").mockReturnValue(now);
    for (let i = 0; i < 20; i += 1) expect((await offer(await sign(), {}, `3.3.3.${i}`)).status).toBe(200);
    // A wallet that changes its address is still the same payer, and asking again doesn't help.
    const late = await sign();
    for (const ip of ["4.4.4.1", "4.4.4.2", "4.4.4.3"]) expect(await offer(late, {}, ip)).toMatchObject({ status: 429, charged: "unknown" });
    expect(transfers()).toBe(20);
    expect((await offer(await sign(otherBuyer), {}, "9.9.9.9")).status).toBe(200);
    vi.spyOn(Date, "now").mockReturnValue(now + 61_000);
    expect((await offer(late, {}, "4.4.4.4")).status).toBe(200);
  });
  it("ATTACK junk without a valid signature doesn't fill the store with refusals", async () => {
    const payment = await sign();
    const before = redis.data.size;
    for (let i = 0; i < 60; i += 1) await offer(payment, { transaction: base58Encode(crypto.getRandomValues(new Uint8Array(64))), signedTransaction: "AA==" });
    expect(redis.data.size - before).toBeLessThanOrEqual(20);
  });
  it("a refusal of a stranger's guess can't hide a payment that has settled", async () => {
    const payment = await sign();
    let release = () => undefined as void;
    lookup.hold = new Promise<void>((resolve) => { release = resolve; });
    const running = offer(payment);
    await vi.waitFor(() => expect(lookup.count).toBe(1));
    release();
    expect((await running).status).toBe(200);
    for (const signedTransaction of ["AA==", undefined]) expect(await offer(payment, { signedTransaction, authorization: (await sign(otherBuyer)).payload.payload })).not.toHaveProperty("charged", false);
    expect(await offer(payment)).toMatchObject({ status: 200, repeated: true });
  });
});

describe("the state of the test network", () => {
  let now: number, slot: number, fail: null | (() => never);
  const keys = new Map<string, string>();
  beforeEach(() => {
    forgetTestNetwork(); keys.clear();
    now = Date.parse("2026-12-30T00:00:00Z"); slot = 1; fail = null;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    vi.stubGlobal("setTimeout", ((run: () => void, ms = 0) => { if (ms < 4_000) { now += ms; setImmediate(run); } return 0; }) as unknown as typeof setTimeout);
    vi.spyOn(world.facilitator.rpc, "getHealth").mockImplementation(async () => { fail?.(); return "ok"; });
    vi.spyOn(world.facilitator.rpc, "getSlot").mockImplementation(async () => { fail?.(); return (slot += 1); });
    vi.stubGlobal("fetch", async (_: unknown, init?: RequestInit) => {
      const [command, key, value] = JSON.parse(String(init!.body)) as string[];
      if (command === "SET" && !keys.has(key!)) keys.set(key!, value!);
      if (command === "DEL") keys.delete(key!);
      return Response.json({ result: keys.get(key!) ?? null });
    });
  });
  it("ATTACK its RPC server only limits PQ402's own requests (HTTP 429): it isn't called down", async () => {
    // Every free tool asks this server, so visitors can use up what it allows PQ402.
    fail = () => { throw new RpcError("RPC getHealth failed (429)", 429); };
    let state = "";
    for (let i = 0; i < 8; i += 1) { state = await testNetwork(); now += 4_000; }
    expect(state).toBe("up");
  });
  it("ATTACK one failure on another server, long over, doesn't turn a one-second failure here into an outage", async () => {
    expect(await testNetwork()).toBe("up");
    now += 5_000;
    // Another server failed once, and nobody asked it again.
    keys.set("pq402:test-network:failing-since", String(now));
    for (let i = 0; i < 3; i += 1) { now += 10_000; expect(await testNetwork()).toBe("up"); }
    now += 10_000;
    fail = () => { throw new Error("offline"); };
    expect(await testNetwork()).toBe("up");
  });
});
