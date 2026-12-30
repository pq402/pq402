import { createKeyPairSignerFromBytes } from "@solana/kit";
import { EXACT_USDC, createExactFacilitator, NETWORK_SOLANA_MAINNET } from "@pq402xyz/sdk/x402";
import { x402ResourceServer } from "@x402/core/server";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { paymentMiddleware } from "@x402/hono";
import { ExactSvmScheme as OfficialBuyer } from "@x402/svm/exact/client";
import { ExactSvmScheme as OfficialSeller } from "@x402/svm/exact/server";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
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
const facilitator = () => createExactFacilitator({ network: NETWORK, feePayer: sponsor.secretKey, rpcUrl: chain.url, fetch: chain.fetch, store: new SharedStore(), assets: { [USDC]: 1n }, feeBudget: { lamports: 1_000_000_000n } });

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
const fakeTime = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"], now: Date.now() });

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
