import { createKeyPairSignerFromBytes } from "@solana/kit";
import { EXACT_USDC, createExactFacilitator, NETWORK_SOLANA_MAINNET, standardExact } from "@pq402xyz/sdk/x402";
import { createFacilitator, createPaywall, MainnetRpc, MemoryPaymentStore } from "@pq402xyz/sdk";
import { x402ResourceServer } from "@x402/core/server";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { paymentMiddleware } from "@x402/hono";
import { ExactSvmScheme as OfficialBuyer } from "@x402/svm/exact/client";
import { ExactSvmScheme as OfficialSeller } from "@x402/svm/exact/server";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SharedStore } from "./support/shared-store.js";
import { startSvmChain, type SvmChain, type SvmWallet } from "./support/svm-chain.js";

/** What a slow or hanging server does to the time a request takes. The clock is a fake one, so these take seconds. */
const NETWORK = NETWORK_SOLANA_MAINNET;
const USDC = EXACT_USDC[NETWORK];
const PRICE = 10_000n;
const URL_ = "https://shop.example/a";

let chain: SvmChain;
let sponsor: SvmWallet;
let buyer: SvmWallet;
let seller: SvmWallet;

beforeEach(async () => {
  chain = await startSvmChain({ genesisHash: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" });
  [sponsor, buyer, seller] = [1, 2, 3].map((seed) => chain.createWallet(seed)) as [SvmWallet, SvmWallet, SvmWallet];
  chain.airdrop(sponsor.address, 1_000_000_000n);
  chain.createMint({ address: USDC, decimals: 6 });
  await chain.createTokenAccount(buyer.address, USDC, 1_000_000n);
  await chain.createTokenAccount(seller.address, USDC, 0n);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  return chain.close();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const facilitator = (store = new SharedStore()) => createExactFacilitator({ network: NETWORK, feePayer: sponsor.secretKey, rpcUrl: chain.url, fetch: chain.fetch, store, assets: { [USDC]: 1n }, feeBudget: { lamports: 1_000_000_000n } });

/** Runs the clock until the work is done, in steps of 100 ms. */
async function run<T>(work: Promise<T>, most = 400_000): Promise<T> {
  let isDone = false;
  const done = () => void (isDone = true);
  work.then(done, done);
  for (let at = 0; !isDone && at < most; at += 100) {
    await vi.advanceTimersByTimeAsync(100);
    // Signatures and hashes of the platform take real time.
    await new Promise((resolve) => setImmediate(resolve));
  }
  if (!isDone) throw new Error("It didn't end in time");
  return work;
}
function fakeTime(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"], now: Date.now() });
  // Node.js counts this one itself.
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const limit = new AbortController();
    setTimeout(() => limit.abort(new DOMException("late", "TimeoutError")), ms);
    return limit.signal;
  });
}

/** A PQ402 facilitator behind HTTP. `settle` gets the number of the question and the seconds since the start, and gives its seconds and its answer. */
type Answer = "pending" | "paid" | number;
function remote(settle: (n: number, at: number) => [number, Answer], supported: (n: number, at: number) => [number, "yes" | "no" | number] = () => [0, "yes"]) {
  const startedAt = Date.now();
  const seconds = () => (Date.now() - startedAt) / 1000;
  const asked: Array<{ at: number; isCut: boolean }> = [];
  let lists = 0;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const isList = String(input).endsWith("supported");
    const [takes, answer] = isList ? supported((lists += 1), seconds()) : settle(asked.length + 1, seconds());
    const question = { at: seconds(), isCut: false };
    if (!isList) asked.push(question);
    await new Promise<void>((resolve, reject) => {
      setTimeout(resolve, takes * 1000);
      init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason as Error));
    }).catch((error: unknown) => {
      question.isCut = true;
      throw error;
    });
    if (typeof answer === "number") return new Response("", { status: answer });
    if (isList) return Response.json({ kinds: answer === "yes" ? [{ x402Version: 2, scheme: "exact", network: NETWORK, extra: { feePayer: sponsor.address, transactionVersions: [0], attempts: true } }] : [] });
    return Response.json({ success: answer === "paid", transaction: "sent", network: NETWORK, ...(answer === "pending" && { errorReason: "settlement_pending" }) });
  };
  const exact = standardExact({ network: NETWORK, amount: PRICE, payTo: seller.address, facilitatorUrl: "https://facilitator.example", fetch });
  return { exact, asked, lists: () => lists, shop: createPaywall({ networks: [], exact }) };
}
const HANGS = 1_000_000;
const paying = (header: string, signal?: AbortSignal) => new Request(URL_, { headers: { "PAYMENT-SIGNATURE": header }, ...(signal && { signal }) });
/** The status, and how many seconds it took. */
async function timed(work: () => Promise<Response>, after = 0): Promise<{ status: number; took: number }> {
  await sleep(after * 1000);
  const at = Date.now();
  const { status } = await work();
  return { status, took: (Date.now() - at) / 1000 };
}

/** x402's own server, with this facilitator in its process, and the header that its buyer signs for it. */
async function officialShop(exact: ReturnType<typeof facilitator>, handler: () => void) {
  const own = { verify: (paymentPayload: never, paymentRequirements: never) => exact.verify({ x402Version: 2, paymentPayload, paymentRequirements }), settle: (paymentPayload: never, paymentRequirements: never) => exact.settle({ x402Version: 2, paymentPayload, paymentRequirements }), getSupported: async () => ({ kinds: [exact.supported()], extensions: [], signers: {} }) };
  const app = new Hono();
  app.use(paymentMiddleware({ "GET /a": { accepts: { scheme: "exact", network: NETWORK, payTo: seller.address, price: { amount: String(PRICE), asset: USDC } } } }, new x402ResourceServer(own as never).register(NETWORK, new OfficialSeller())));
  app.get("/a", (c) => (handler(), c.text("report")));
  let header = "";
  const signer = await createKeyPairSignerFromBytes(buyer.secretKey);
  await wrapFetchWithPayment(async (input, init) => {
    const request = new Request(input, init);
    header = request.headers.get("PAYMENT-SIGNATURE") ?? "";
    return header ? new Response("captured") : app.fetch(request);
  }, new x402Client().register("solana:*", new OfficialBuyer(signer, { rpcUrl: chain.url })))(URL_);
  return { app, header };
}

it("doesn't let x402's official server ask for a new payment while another request checks this one", async () => {
  const exact = facilitator();
  await exact.isReady();
  const { app, header } = await officialShop(exact, () => undefined);
  const paymentPayload = JSON.parse(atob(header));
  fakeTime();
  // It lands late, so that it is still open when the claim ends.
  const statuses = Date.now() + 25_000;
  chain.onCall("getSignatureStatuses", async ({ run: answer }) => (Date.now() < statuses ? { context: { slot: 1 }, value: [null] } : answer()));
  // The first request holds the claim for 13 seconds.
  chain.onCall("simulateTransaction", async ({ run: answer }) => (await sleep(9_000), answer()));
  chain.onCall("getEpochInfo", async ({ run: answer }) => (await sleep(4_000), answer()));
  const first = exact.settle({ x402Version: 2, paymentPayload, paymentRequirements: paymentPayload.accepted });
  await run(sleep(500));
  const verified = exact.verify({ x402Version: 2, paymentPayload, paymentRequirements: paymentPayload.accepted });
  const again = Promise.resolve(app.fetch(new Request(URL_, { headers: { "PAYMENT-SIGNATURE": header } })));
  expect(await run(verified)).toMatchObject({ isValid: true });
  await run(again);
  expect((await run(first)).success).toBe(true);
  // The first request has the success, so this one says that the payment was used. It has no new bill.
  expect((await again).headers.has("PAYMENT-REQUIRED")).toBe(false);
});

describe("one limit for a whole request", () => {
  let header: string;
  beforeEach(async () => {
    ({ header } = await officialShop(facilitator(), () => undefined));
    fakeTime();
  });

  it.each<[string, Parameters<typeof remote>]>([
    ["fails after 14 s twice, then hangs", [(n) => (n <= 2 ? [14.4, 500] : [HANGS, 500])]],
    ["does that, and hangs when it is asked what it supports", [(n) => (n <= 2 ? [14.4, 500] : [HANGS, 500]), () => [HANGS, 500]]],
    ["hangs", [() => [HANGS, 500]]],
    ["fails at once for 40 s, then hangs", [(_, at) => (at < 40 ? [0, 500] : [HANGS, 500])]],
    ["says pending for 60 s, then hangs", [(_, at) => (at < 60 ? [0.2, "pending"] : [HANGS, 500])]],
    ["never gets further than pending", [() => [45, "pending"]]],
  ])("holds for the first request and for copies if the facilitator %s", async (_, plan) => {
    const { shop } = remote(...plan);
    const handler = vi.fn(() => new Response("ok"));
    const answers = await run(Promise.all([0, 1, 20, 60].map((after) => timed(() => shop(paying(header), handler), after))));
    expect(answers.map(({ status }) => status)).toEqual([502, 502, 502, 502]);
    // PQ402's buyers wait for 120 seconds.
    expect(Math.max(...answers.map(({ took }) => took))).toBeLessThan(117);
    expect(handler).not.toHaveBeenCalled();
  });

  it("asks no question that a slow one before shows to be too long", async () => {
    const { shop, asked } = remote((n, at) => [n === 1 || at > 80 ? 45 : 0.1, "pending"]);
    expect((await run(timed(() => shop(paying(header), () => new Response("ok"))))).status).toBe(502);
    expect(asked.length).toBeGreaterThan(2);
    expect(asked.filter(({ isCut }) => isCut)).toEqual([]);
  });

  it("lets a buyer who comes back late go on, and 40 of them cost as much as one", async () => {
    const questions: number[] = [];
    for (const copies of [1, 40]) {
      const { shop, asked } = remote((_, at) => [1, at < 130 ? "pending" : "paid"]);
      const answers = await run(Promise.all([timed(() => shop(paying(header), () => new Response("ok"))), ...Array.from({ length: copies }, () => timed(() => shop(paying(header), () => new Response("ok")), 60))]));
      expect(answers[0]!.status).toBe(502);
      expect(answers.slice(1).filter(({ status }) => status === 200)).toHaveLength(1);
      expect(Math.max(...answers.map(({ took }) => took))).toBeLessThan(117);
      questions.push(asked.filter(({ at }) => at < 130).length);
    }
    expect(questions[1]).toBe(questions[0]);
  });
});

describe("the standard offer", () => {
  const bill = async (shop: ReturnType<typeof createPaywall>) => {
    const at = Date.now();
    const answer = await shop(new Request(URL_), () => new Response("ok"));
    return { networks: ((await answer.json()) as { accepts: Array<{ network: string }> }).accepts.map(({ network }) => network), took: (Date.now() - at) / 1000 };
  };
  const BRIDGE = "solana-mainnet-bridge";
  const mixed = (exact: ReturnType<typeof remote>["exact"]) =>
    createPaywall({ networks: [BRIDGE], payTo: seller.address, priceLamports: 1_000_000, exact, facilitator: createFacilitator({ payTo: seller.address, store: new MemoryPaymentStore(), mainnetRpc: new MainnetRpc({ url: chain.url, fetch: chain.fetch }) }) });

  it("stays for 10 minutes while the facilitator is slow, and goes with a clear no", async () => {
    fakeTime();
    let list: [number, "yes" | "no" | number] = [0, "yes"];
    const shop = mixed(remote(() => [0, 500], () => list).exact);
    expect((await run(bill(shop))).networks).toEqual([BRIDGE, NETWORK]);
    // Slower than the 2 seconds that a route with other offers waits, or no answer at all.
    for (const takes of [3, HANGS]) {
      list = [takes, "yes"];
      await run(sleep(61_000));
      const slow = await run(bill(shop));
      expect(slow.networks).toEqual([BRIDGE, NETWORK]);
      expect(slow.took).toBeLessThan(2.5);
    }
    await run(sleep(600_000), 700_000);
    expect((await run(bill(shop))).networks).toEqual([BRIDGE]);
    list = [0, "yes"];
    await run(sleep(61_000));
    expect((await run(bill(shop))).networks).toEqual([BRIDGE, NETWORK]);
    list = [0, "no"];
    await run(sleep(61_000));
    expect((await run(bill(shop))).networks).toEqual([BRIDGE]);
    list = [3, "yes"];
    expect((await run(bill(shop))).networks).toEqual([BRIDGE]);
  });

  it("isn't waited for by a request with a payment, on a route that has no other", async () => {
    const { header } = await officialShop(facilitator(), () => undefined);
    fakeTime();
    const { shop, lists } = remote(() => [0, "paid"], () => [HANGS, 500]);
    const { took } = await run(timed(() => shop(paying(header), () => new Response("ok"))));
    // One question about what it supports, which ends after 10 seconds. Before, the offer waited for one and the payment for another.
    expect(took).toBeLessThan(11);
    expect(lists()).toBe(1);
  });
});

it("stops asking once the buyer hung up, so another server can serve them, and lets a copy go on", async () => {
  const store = new SharedStore();
  const shops = [1, 2].map(() => createPaywall({ networks: [], exact: standardExact({ network: NETWORK, amount: PRICE, payTo: seller.address, facilitator: facilitator(store) }) }));
  for (const [again, atOther] of [["at another server", true], ["at the same one", false]] as const) {
    const { header } = await officialShop(facilitator(store), () => undefined);
    fakeTime();
    const landsAt = Date.now() + 50_000;
    chain.onCall("getSignatureStatuses", async ({ run: answer }) => (Date.now() < landsAt ? { context: { slot: 1 }, value: [null] } : answer()));
    const handler = vi.fn(() => new Response("ok"));
    const stop = new AbortController();
    const first = shops[0]!(paying(header, stop.signal), handler);
    // After the first question, and before the payment is confirmed.
    setTimeout(() => stop.abort(), 20_000);
    const second = timed(() => shops[atOther ? 1 : 0]!(paying(header), handler), atOther ? 21 : 5);
    expect([again, (await run(second)).status]).toEqual([again, 200]);
    expect((await run(first)).status).toBe(502);
    expect(handler).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
    vi.restoreAllMocks();
    chain.svm.expireBlockhash();
  }
});
