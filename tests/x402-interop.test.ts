import { createKeyPairSignerFromBytes } from "@solana/kit";
import { createPaywall, createFacilitator, EdgenetRpc, HEADER_PAYMENT_REQUIRED, HEADER_PAYMENT_RESPONSE, mainnetWalletFromSecretKey, MemoryPaymentStore, MainnetRpc, NETWORK_MAINNET_BRIDGE, type PaywallOptions } from "@pq402xyz/sdk";
import { createExactFacilitator, EXACT_USDC, exactFetch, NETWORK_SOLANA_DEVNET, NETWORK_SOLANA_MAINNET, standardExact, type ExactNetwork } from "@pq402xyz/sdk/x402";
import { x402Facilitator } from "@x402/core/facilitator";
import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import { PaymentRequiredV2Schema } from "@x402/core/schemas";
import { decodePaymentResponseHeader, wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { paymentMiddleware } from "@x402/hono";
import { toFacilitatorSvmSigner } from "@x402/svm";
import { ExactSvmScheme as OfficialBuyer } from "@x402/svm/exact/client";
import { ExactSvmScheme as OfficialFacilitator } from "@x402/svm/exact/facilitator";
import { ExactSvmScheme as OfficialSeller } from "@x402/svm/exact/server";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { SharedStore } from "./support/shared-store.js";
import { startSvmChain, type SvmChain } from "./support/svm-chain.js";

/**
 * The unmodified @x402 packages against PQ402, both ways. LiteSVM executes every transfer, offline: signatures, blockhashes, the
 * token program and balances are real, and only the network around it isn't.
 */
const GENESIS = {
  [NETWORK_SOLANA_MAINNET]: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
  [NETWORK_SOLANA_DEVNET]: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
};
const PRICE = 10_000n;
const URL_ = "https://shop.example/report";
const FACILITATOR = "https://facilitator.example/api/v1";

let chain: SvmChain;
afterEach(() => chain.close());

async function setUp(network: ExactNetwork) {
  chain = await startSvmChain({ genesisHash: GENESIS[network] });
  const [sponsor, buyer, seller] = [1, 2, 3].map((seed) => chain.createWallet(seed)) as [ReturnType<SvmChain["createWallet"]>, ReturnType<SvmChain["createWallet"]>, ReturnType<SvmChain["createWallet"]>];
  const usdc = EXACT_USDC[network];
  chain.airdrop(sponsor.address, 1_000_000_000n);
  chain.createMint({ address: usdc, decimals: 6 });
  await chain.createTokenAccount(buyer.address, usdc, 1_000_000n);
  await chain.createTokenAccount(seller.address, usdc, 0n);
  const exact = createExactFacilitator({ network, feePayer: sponsor.secretKey, rpcUrl: chain.url, store: new SharedStore(), assets: { [usdc]: PRICE }, feeBudget: { lamports: 1_000_000n } });
  const balances = async () => ({ buyer: await chain.tokenBalance(buyer.address, usdc), seller: await chain.tokenBalance(seller.address, usdc) });
  return { sponsor, buyer, seller, usdc, exact, balances };
}

/** What the paywall needs for its own payments. No PQ402 payment is made here. */
function pq402Terms(network: ExactNetwork, payTo: string, exact?: ReturnType<typeof createExactFacilitator>): PaywallOptions {
  const store = new MemoryPaymentStore();
  if (network === NETWORK_SOLANA_MAINNET) {
    const facilitator = createFacilitator({ store, mainnetRpc: new MainnetRpc({ url: chain.url }), rpcUrl: chain.url, exact });
    return { networks: [NETWORK_MAINNET_BRIDGE], priceUsdc: PRICE, payTo, facilitator };
  }
  return { priceLamports: 1_000, payTo, facilitator: createFacilitator({ store, rpc: new EdgenetRpc({ url: chain.url }), exact }) };
}

async function officialClient(secretKey: Uint8Array) {
  const signer = await createKeyPairSignerFromBytes(secretKey);
  return new x402Client().register("solana:*", new OfficialBuyer(signer, { rpcUrl: chain.url }));
}

describe.each([NETWORK_SOLANA_MAINNET, NETWORK_SOLANA_DEVNET] as ExactNetwork[])("the official x402 client pays a PQ402 paywall on %s", (network) => {
  it("next to PQ402's own offers, with one real transfer", async () => {
    const { sponsor, buyer, seller, usdc, exact, balances } = await setUp(network);
    const paywall = createPaywall({ ...pq402Terms(network, seller.address), exact: standardExact({ network, amount: PRICE, payTo: seller.address, facilitator: exact }) });
    let served = 0;
    const shop: typeof fetch = (input, init) => paywall(new Request(input, init), (_request, { settle }) => {
      served += 1;
      return Response.json({ report: "ready", payer: settle.payer });
    });
    const unpaid = await shop(URL_);
    const { accepts } = JSON.parse(atob(unpaid.headers.get(HEADER_PAYMENT_REQUIRED)!)) as { accepts: Array<{ network: string }> };
    expect(accepts.map((offer) => offer.network)).toEqual([network === NETWORK_SOLANA_MAINNET ? NETWORK_MAINNET_BRIDGE : "solana-edgenet-pq", network]);

    const lamports = chain.balance(sponsor.address);
    const pay = wrapFetchWithPayment(shop, await officialClient(buyer.secretKey));
    const response = await pay(URL_);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ report: "ready", payer: buyer.address });
    const settled = decodePaymentResponseHeader(response.headers.get(HEADER_PAYMENT_RESPONSE)!);
    expect(settled).toMatchObject({ success: true, network, payer: buyer.address, amount: String(PRICE) });
    expect(chain.svm.getTransaction(settled.transaction as never)).not.toBeNull();
    expect(await balances()).toEqual({ buyer: 1_000_000n - PRICE, seller: PRICE });
    // Two signatures, and a priority fee of one lamport at the most. The buyer needs no SOL.
    expect(lamports - chain.balance(sponsor.address)).toBeLessThanOrEqual(10_001n);
    expect(chain.balance(buyer.address)).toBe(0n);
    expect(await chain.tokenBalance(sponsor.address, usdc).catch(() => 0n)).toBe(0n);
    expect(served).toBe(1);
  });

  it("through the facilitator's HTTP API, which the official facilitator client can read", async () => {
    const { buyer, seller, exact, balances } = await setUp(network);
    const facilitator = createFacilitator({ store: new MemoryPaymentStore(), rpc: new EdgenetRpc({ url: chain.url }), exact });
    const api = overHttp(facilitator);
    // The official resource server reads /supported through this, and refuses an answer it can't use.
    const original = globalThis.fetch;
    globalThis.fetch = api;
    try {
      const supported = await new HTTPFacilitatorClient({ url: FACILITATOR }).getSupported();
      expect(supported.kinds).toContainEqual({ x402Version: 2, scheme: "exact", network, extra: { feePayer: exact.feePayer, transactionVersions: [0], attempts: true } });
    } finally {
      globalThis.fetch = original;
    }
    const paywall = createPaywall({ networks: [], exact: standardExact({ network, amount: PRICE, payTo: seller.address, facilitatorUrl: FACILITATOR, fetch: api }) });
    const pay = wrapFetchWithPayment((input, init) => paywall(new Request(input, init), () => new Response("ok")), await officialClient(buyer.secretKey));
    expect((await pay(URL_)).status).toBe(200);
    expect(await balances()).toEqual({ buyer: 1_000_000n - PRICE, seller: PRICE });
  });

  it("and the official server and middleware settle through PQ402's facilitator, in both payment flows", async () => {
    const { buyer, seller, exact, balances } = await setUp(network);
    for (const [index, paymentFlow] of ["authorization", "upfront"].entries()) {
      const app = officialShop(network, seller.address, ownFacilitator(exact), paymentFlow);
      const pay = wrapFetchWithPayment((input, init) => Promise.resolve(app.fetch(new Request(input, init))), await officialClient(buyer.secretKey));
      expect((await pay(URL_)).status).toBe(200);
      expect((await balances()).seller).toBe(PRICE * BigInt(index + 1));
    }
  });
});

describe("the standard offer alone", () => {
  it("passes the strict schema of the official packages, which refuses PQ402's network names", async () => {
    const { seller, exact } = await setUp(NETWORK_SOLANA_MAINNET);
    const offer = standardExact({ network: NETWORK_SOLANA_MAINNET, amount: PRICE, payTo: seller.address, facilitator: exact });
    const terms = async (options: PaywallOptions) => (await createPaywall(options)(new Request(URL_), () => new Response())).json();
    expect(PaymentRequiredV2Schema.safeParse(await terms({ networks: [], exact: offer })).success).toBe(true);
    expect(PaymentRequiredV2Schema.safeParse(await terms({ ...pq402Terms(NETWORK_SOLANA_MAINNET, seller.address), exact: offer })).success).toBe(false);
  });
});

describe("the PAYMENT-REQUIRED header", () => {
  /** With a URL and a description as long as those of pq402.com's own paid routes. */
  const url = "https://pq402.com/api/v1/paid/mainnet/solana-snapshot";
  const description = "A snapshot of Solana's state, with an ML-DSA-65 receipt";
  it.each([NETWORK_SOLANA_MAINNET, NETWORK_SOLANA_DEVNET] as ExactNetwork[])("grows by one short offer on %s, and stays under what Python's aiohttp reads", async (network) => {
    const { seller, exact } = await setUp(network);
    const size = async (options: PaywallOptions) =>
      (await createPaywall({ ...options, description })(new Request(url), () => new Response())).headers.get(HEADER_PAYMENT_REQUIRED)!.length;
    const own = pq402Terms(network, seller.address);
    const offer = standardExact({ network, amount: PRICE, payTo: seller.address, facilitator: exact });
    const [before, after, alone] = [await size(own), await size({ ...own, exact: offer }), await size({ networks: [], exact: offer })];
    console.info(`PAYMENT-REQUIRED bytes on ${network}: ${before} without the standard offer, ${after} with it, ${alone} for it alone`);
    expect(after - before).toBeLessThan(600);
    expect(after).toBeLessThan(8_190);
    expect(alone).toBeLessThan(1_200);
  });
});

describe.each([NETWORK_SOLANA_MAINNET, NETWORK_SOLANA_DEVNET] as ExactNetwork[])("PQ402's client pays the official x402 server on %s", (network) => {
  it.each(["authorization", "upfront"])("with the official middleware and facilitator, flow %s", async (paymentFlow) => {
    const { sponsor, buyer, seller, balances } = await setUp(network);
    const signer = toFacilitatorSvmSigner(await createKeyPairSignerFromBytes(sponsor.secretKey), { defaultRpcUrl: chain.url });
    const facilitator = new x402Facilitator().register(network, new OfficialFacilitator(signer));
    const app = officialShop(network, seller.address, facilitator, paymentFlow);
    const shop: typeof fetch = async (input, init) => (String(input).startsWith(chain.url) ? fetch(input, init) : app.fetch(new Request(input, init)));
    const result = await exactFetch(URL_, { method: "POST", body: '{"q":1}' }, {
      wallet: mainnetWalletFromSecretKey(buyer.secretKey), network, rpc: chain.url, maxAmount: PRICE, fetch: shop,
    });
    expect(result.response.status).toBe(200);
    expect(await result.response.json()).toEqual({ body: '{"q":1}' });
    expect(result.paid).toBe("yes");
    expect(await balances()).toEqual({ buyer: 1_000_000n - PRICE, seller: PRICE });
  });
});

describe("optional fields in an official offer", () => {
  it.each([
    ["a blockhash that the buyer doesn't use", { recentBlockhash: "9".repeat(43), lastValidBlockHeight: "1" }],
    ["an empty memo", { memo: "" }],
    ["no splits", { splits: null }],
    ["no flow", { paymentFlow: null }],
  ])("PQ402's client pays one with %s", async (_name, extra) => {
    const { sponsor, buyer, seller, balances } = await setUp(NETWORK_SOLANA_MAINNET);
    const signer = toFacilitatorSvmSigner(await createKeyPairSignerFromBytes(sponsor.secretKey), { defaultRpcUrl: chain.url });
    const facilitator = new x402Facilitator().register(NETWORK_SOLANA_MAINNET, new OfficialFacilitator(signer));
    const app = officialShop(NETWORK_SOLANA_MAINNET, seller.address, facilitator, "authorization", extra);
    const shop: typeof fetch = async (input, init) => (String(input).startsWith(chain.url) ? fetch(input, init) : app.fetch(new Request(input, init)));
    const terms = JSON.parse(atob((await shop(URL_)).headers.get(HEADER_PAYMENT_REQUIRED)!)) as { accepts: Array<{ extra: object }> };
    expect(terms.accepts[0]!.extra).toMatchObject(extra);
    const result = await exactFetch(URL_, undefined, { wallet: mainnetWalletFromSecretKey(buyer.secretKey), network: NETWORK_SOLANA_MAINNET, rpc: chain.url, maxAmount: PRICE, fetch: shop });
    expect([result.response.status, result.paid]).toEqual([200, "yes"]);
    expect(await balances()).toEqual({ buyer: 1_000_000n - PRICE, seller: PRICE });
  });
});

/** The reference server: @x402/hono on an @x402/core resource server with the @x402/svm scheme. */
function officialShop(network: ExactNetwork, payTo: string, facilitator: object, paymentFlow: string, extra: object = {}): Hono {
  const app = new Hono();
  const accepts = { scheme: "exact", network, payTo, price: { amount: String(PRICE), asset: EXACT_USDC[network] }, extra: { paymentFlow, ...extra } };
  app.use(paymentMiddleware({ "/report": { accepts, description: "A report", mimeType: "application/json" } } as never, new x402ResourceServer(facilitator as never).register(network, new OfficialSeller())));
  app.all("/report", async (c) => c.json({ body: await c.req.text() }));
  return app;
}

/** PQ402's facilitator in the shape that the official server calls. */
const ownFacilitator = (exact: ReturnType<typeof createExactFacilitator>) => ({
  verify: (paymentPayload: never, paymentRequirements: never) => exact.verify({ x402Version: 2, paymentPayload, paymentRequirements }),
  settle: (paymentPayload: never, paymentRequirements: never) => exact.settle({ x402Version: 2, paymentPayload, paymentRequirements }),
  getSupported: async () => ({ kinds: [exact.supported()], extensions: [], signers: { [exact.network]: [exact.feePayer] } }),
});

/** The three calls of the facilitator API, as pq402.com answers them. */
function overHttp(facilitator: ReturnType<typeof createFacilitator>): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname.split("/").pop();
    if (path === "supported") return Response.json(facilitator.getSupported());
    const body = (await request.json()) as never;
    return Response.json(path === "verify" ? await facilitator.verify(body) : await facilitator.settle(body));
  };
}
