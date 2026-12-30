import { BridgePaymentError, encodeHeaderJson, HEADER_PAYMENT_RESPONSE, MainnetRpc, mainnetWalletFromSecretKey, NETWORK_MAINNET_BRIDGE, PaymentLimitError, createPaywall, type PaymentRequirements, type PreparedBridgePayment } from "@pq402xyz/sdk";
import { createPq402Fetch, createSpendingPolicy, Pq402AgentError, type AgentPayment, type Pq402FetchOptions } from "@pq402xyz/sdk/agents";
import { createExactFacilitator, EXACT_USDC, exactFetch, isExactOffer, NETWORK_SOLANA_DEVNET, NETWORK_SOLANA_MAINNET, standardExact, type ExactPaymentOptions } from "@pq402xyz/sdk/x402";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SharedStore } from "./support/shared-store.js";
import { startSvmChain, type SvmChain, type SvmWallet } from "./support/svm-chain.js";

/** What a buyer is protected from, with real transfers on an offline chain. */
const NETWORK = NETWORK_SOLANA_MAINNET;
const USDC = EXACT_USDC[NETWORK];
const ORIGIN = "https://shop.example";
const PRICE = 10_000n;

let chain: SvmChain;
let sponsor: SvmWallet;
let buyer: SvmWallet;
let seller: SvmWallet;
let shop: typeof fetch;
let paidRequests: Request[];

beforeEach(async () => {
  chain = await startSvmChain({ genesisHash: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" });
  [sponsor, buyer, seller] = [1, 2, 3].map((seed) => chain.createWallet(seed)) as [SvmWallet, SvmWallet, SvmWallet];
  chain.airdrop(sponsor.address, 1_000_000_000n);
  chain.createMint({ address: USDC, decimals: 6 });
  await chain.createTokenAccount(buyer.address, USDC, 1_000_000n);
  await chain.createTokenAccount(seller.address, USDC, 0n);
  const facilitator = createExactFacilitator({ network: NETWORK, feePayer: sponsor.secretKey, rpcUrl: chain.url, store: new SharedStore(), assets: { [USDC]: PRICE }, feeBudget: { lamports: 1_000_000n }, confirmTimeoutMs: 300 });
  const paywall = createPaywall({ networks: [], exact: standardExact({ network: NETWORK, amount: PRICE, payTo: seller.address, facilitator }) });
  paidRequests = [];
  shop = async (input, init) => {
    const request = new Request(input, init);
    if (request.headers.has("payment-signature")) paidRequests.push(request.clone());
    return paywall(request, async () => Response.json({ body: await request.text() }));
  };
});
afterEach(() => chain.close());

const received = () => chain.tokenBalance(seller.address, USDC);
const wallet = () => mainnetWalletFromSecretKey(buyer.secretKey);
const pay = (options: Partial<ExactPaymentOptions> = {}) => exactFetch(`${ORIGIN}/a`, undefined, { wallet: wallet(), network: NETWORK, rpc: chain.url, maxAmount: PRICE, fetch: through(options.fetch ?? shop), ...withoutFetch(options) });
/** The chain answers its own address, and everything else goes to the shop. */
const through = (target: typeof fetch): typeof fetch => (input, init) => (String(input instanceof Request ? input.url : input).startsWith(chain.url) ? chain.fetch(input, init) : target(input, init));
const withoutFetch = ({ fetch: _, ...rest }: Partial<ExactPaymentOptions>) => rest;
const offer = (change: Partial<PaymentRequirements> = {}, extra: Record<string, unknown> = {}): PaymentRequirements => ({
  scheme: "exact", network: NETWORK, amount: String(PRICE), asset: USDC, payTo: seller.address, maxTimeoutSeconds: 60, ...change, extra: { feePayer: sponsor.address, ...extra },
});
const asking = (...accepts: PaymentRequirements[]): typeof fetch => async () => Response.json({ x402Version: 2, resource: { url: `${ORIGIN}/a` }, accepts }, { status: 402 });

describe("exactFetch", () => {
  it("pays once and proves it with its own RPC server", async () => {
    const result = await pay();
    expect(result).toMatchObject({ paid: "yes" });
    expect(result.response.status).toBe(200);
    expect(await received()).toBe(PRICE);
  });

  it("signs nothing above the limit, and needs one", async () => {
    let asked = 0;
    const watching = { address: buyer.address, signTransaction: () => { asked += 1; return new Uint8Array(); } };
    await expect(pay({ maxAmount: PRICE - 1n, wallet: watching })).rejects.toThrow(PaymentLimitError);
    await expect(pay({ maxAmount: undefined as never, wallet: watching })).rejects.toThrow("maxAmount");
    await expect(pay({ wallet: watching, beforeSign: () => { throw new Error("no"); } })).rejects.toThrow("no");
    expect(asked).toBe(0);
    expect(paidRequests).toEqual([]);
  });

  it.each([
    ["another network", { network: NETWORK_SOLANA_DEVNET }, {}],
    ["another token", { asset: "So11111111111111111111111111111111111111112" }, {}],
    ["another scheme", { scheme: "upto" }, {}],
    ["no fee payer", {}, { feePayer: undefined }],
    ["a fee payer without a key", {}, { feePayer: "1".repeat(32) }],
    ["a seller without a key", { payTo: "1".repeat(32) }, {}],
    ["splits", {}, { splits: [{ payTo: "x", amount: "1" }] }],
    ["account creation", {}, { ataCreationRequired: true }],
    ["an escrow", {}, { paymentFlow: "escrow" }],
    ["a transfer method", {}, { assetTransferMethod: "permit2" }],
    ["only version 1", {}, { transactionVersions: [1] }],
    ["a malformed version list", {}, { transactionVersions: [0, "legacy"] }],
    ["a memo that is too long", {}, { memo: "x".repeat(257) }],
    ["a Bridge Mode memo", {}, { memo: `pq402:${"0".repeat(64)}` }],
    ["a fraction", { amount: "1.5" }, {}],
    ["zero", { amount: "0" }, {}],
    ["more than 64 bits", { amount: String(1n << 64n) }, {}],
    ["a number", { amount: 5 as never }, {}],
  ])("refuses an offer with %s", async (_name, change, extra) => {
    expect(isExactOffer(offer(), NETWORK, USDC)).toBe(true);
    expect(isExactOffer(offer(change, extra), NETWORK, USDC)).toBe(false);
    await expect(pay({ fetch: asking(offer(change, extra)), maxAmount: 1n << 70n })).rejects.toThrow("no offer");
  });

  it("never pays its own fee or itself, over plain HTTP, or on another network's RPC server", async () => {
    await expect(pay({ fetch: asking(offer({}, { feePayer: buyer.address })) })).rejects.toThrow("can't be the fee payer");
    await expect(pay({ fetch: asking(offer({ payTo: buyer.address })) })).rejects.toThrow("can't be the fee payer");
    await expect(exactFetch("http://shop.example/a", undefined, { wallet: wallet(), network: NETWORK, rpc: chain.url, maxAmount: PRICE, fetch: shop })).rejects.toThrow("https");
    chain.onCall("getGenesisHash", () => "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG");
    await expect(pay({ fetch: asking(offer()) })).rejects.toThrow("not on");
    expect(paidRequests).toEqual([]);
  });

  it("doesn't send what the wallet changed or didn't sign", async () => {
    const other = mainnetWalletFromSecretKey(chain.createWallet(5).secretKey);
    await expect(pay({ wallet: { address: buyer.address, signTransaction: (bytes) => { const changed = bytes.slice(); changed[changed.length - 2]! ^= 1; return changed; } } })).rejects.toThrow("changed the transaction");
    await expect(pay({ wallet: { address: buyer.address, signTransaction: (bytes) => bytes } })).rejects.toThrow("signature isn't valid");
    await expect(pay({ wallet: { address: buyer.address, signTransaction: other.signTransaction } })).rejects.toThrow("signature isn't valid");
    expect(paidRequests).toEqual([]);
  });

  it("believes no server that only says it was paid", async () => {
    const first = await pay();
    const lying = (transaction: string): typeof fetch => async (input, init) =>
      new Request(input, init).headers.has("payment-signature")
        ? new Response("ok", { headers: { [HEADER_PAYMENT_RESPONSE]: encodeHeaderJson({ success: true, transaction, network: NETWORK }) } })
        : asking(offer())(input, init);
    // A real transaction, but of another payment. And one that nobody has seen.
    expect((await pay({ fetch: lying(first.transaction) })).paid).toBe("unknown");
    expect((await pay({ fetch: lying("") })).paid).toBe("unknown");
    expect(await received()).toBe(PRICE);
  }, 15_000);
});

describe("createPq402Fetch with standard sellers", () => {
  const agent = (mainnet: Partial<NonNullable<Pq402FetchOptions["mainnet"]>> = {}, options: Partial<Pq402FetchOptions> = {}) =>
    createPq402Fetch({
      allowedOrigins: [ORIGIN], allowedMethods: ["GET", "POST"], maxPerCall: 0n, budget: 0n, fetch: through(options.fetch ?? shop),
      mainnet: { wallet: wallet(), authorizationKey: undefined as never, rpc: new MainnetRpc({ url: chain.url }), maxPerCall: { usdc: PRICE }, budget: { usdc: 2n * PRICE }, standardExact: true, ...mainnet },
      ...withoutFetch(options as never),
    });
  const left = (payer: ReturnType<typeof agent>) => payer.budget().find(({ network, asset }) => network === "mainnet" && asset === "USDC")!;

  it("pays, keeps method and body, reports it without a receipt, and counts it", async () => {
    const seen: AgentPayment[] = [];
    const payer = agent({}, { onPayment: (payment) => void seen.push(payment) });
    const response = await payer(`${ORIGIN}/a`, { method: "POST", body: "question" });
    expect(await response.json()).toEqual({ body: "question" });
    expect(seen).toEqual([expect.objectContaining({ paid: "yes", network: NETWORK, asset: "USDC", amount: "10000", payTo: seller.address, payer: buyer.address, receipt: null })]);
    expect(left(payer)).toMatchObject({ reserved: "10000", remaining: "10000" });
  });

  it("is off unless it is turned on", async () => {
    await expect(agent({ standardExact: undefined })(`${ORIGIN}/a`)).rejects.toMatchObject({ code: "mainnet_not_enabled", paid: "no" });
    await expect(agent({}, { mainnet: undefined })(`${ORIGIN}/a`)).rejects.toMatchObject({ code: "mainnet_not_enabled" });
    expect(paidRequests).toEqual([]);
  });

  it("holds to maxPerCall and the budget, also for requests at once", async () => {
    await expect(agent({ maxPerCall: { usdc: PRICE - 1n } })(`${ORIGIN}/a`)).rejects.toMatchObject({ code: "over_call_limit", paid: "no" });
    await expect(agent({ maxPerCall: { lamports: 1_000_000_000n } })(`${ORIGIN}/a`)).rejects.toMatchObject({ code: "over_call_limit" });
    await expect(agent({ budget: {} })(`${ORIGIN}/a`)).rejects.toMatchObject({ code: "over_budget" });
    expect(paidRequests).toEqual([]);
    const payer = agent();
    const results = await Promise.allSettled([1, 2, 3, 4, 5].map((n) => payer(`${ORIGIN}/${n}`)));
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(2);
    for (const result of results) if (result.status === "rejected") expect(result.reason).toMatchObject({ code: "over_budget", paid: "no" });
    expect(await received()).toBe(2n * PRICE);
  });

  it("obeys a spending policy: daily and seller limits, stop, and a store that fails", async () => {
    const daily = createSpendingPolicy({ mainnet: { perDay: { usdc: PRICE } } });
    const payer = agent({}, { policy: daily });
    await payer(`${ORIGIN}/a`);
    await expect(payer(`${ORIGIN}/b`)).rejects.toMatchObject({ code: "over_day_limit", paid: "no" });
    const perSeller = agent({}, { policy: createSpendingPolicy({ mainnet: { perSellerPerDay: { usdc: PRICE - 1n } } }) });
    await expect(perSeller(`${ORIGIN}/a`)).rejects.toMatchObject({ code: "over_seller_limit", paid: "no" });
    const failing = { reserve: async () => { throw new Error("store down"); }, refused: async () => undefined, status: async () => { throw new Error(); } };
    await expect(agent({}, { policy: failing as never })(`${ORIGIN}/a`)).rejects.toMatchObject({ code: "policy_unavailable", paid: "no" });
    expect(await received()).toBe(PRICE);
  });

  it("gives the money back if nothing was sent, and keeps it reserved if the outcome is unknown", async () => {
    const refusing = agent({}, { beforeExactSign: () => { throw new Error("no"); } });
    await expect(refusing(`${ORIGIN}/a`)).rejects.toMatchObject({ code: "payment_not_made", paid: "no" });
    expect(left(refusing)).toMatchObject({ reserved: "0" });
    const lost = agent({}, { fetch: async (input, init) => {
      const response = await shop(input, init);
      if (new Request(input, init).headers.has("payment-signature")) throw new TypeError("connection lost");
      return response;
    } });
    await expect(lost(`${ORIGIN}/a`)).rejects.toMatchObject({ code: "payment_outcome_unknown", paid: "unknown" });
    expect(left(lost)).toMatchObject({ reserved: "10000" });
  });

  it("tells whether the seller delivered, apart from whether it was paid", async () => {
    const seen: AgentPayment[] = [];
    const run = async (answer?: (response: Response) => Response) => {
      const payer = agent({}, { onPayment: (payment) => void seen.push(payment), fetch: async (input, init) => {
        const response = await shop(input, init);
        return answer && new Request(input, init).headers.has("payment-signature") ? answer(response) : response;
      } });
      await payer(`${ORIGIN}/a`).catch(() => undefined);
      return seen.at(-1)!;
    };
    expect(await run()).toMatchObject({ paid: "yes", delivered: true, httpStatus: 200 });
    expect(await run(({ headers }) => new Response("{}", { status: 500, headers }))).toMatchObject({ paid: "yes", delivered: false, httpStatus: 500 });
    const moved = await run(({ headers }) => new Response(null, { status: 302, headers }));
    expect([moved.httpStatus, moved.delivered]).toEqual([302, undefined]);
    const lost = await run(() => { throw new TypeError("connection lost"); });
    expect(lost.paid).toBe("unknown");
    for (const name of ["delivered", "httpStatus"]) expect(lost).not.toHaveProperty(name);
  });

  describe("when the app's own code made a payment", () => {
    /** For example a paid risk check, bought with createPq402Fetch. */
    const failing = async (at: "hook" | "wallet" | "rpc", thrown: Error, stop?: AbortController) => {
      const fail = () => { stop?.abort(thrown); return Promise.reject(thrown); };
      const payer = agent({
        ...(at === "wallet" && { wallet: { address: buyer.address, signTransaction: fail } }),
        ...(at === "rpc" && { rpc: new MainnetRpc({ url: chain.url, fetch: fail }) }),
      }, {
        ...(at === "hook" && { beforeExactSign: stop ? () => stop.abort(thrown) : fail }),
      });
      const error = await payer(`${ORIGIN}/a`, { signal: stop?.signal }).then(() => null, (cause: unknown) => cause);
      expect(left(payer)).toMatchObject({ reserved: "0" });
      expect(paidRequests).toEqual([]);
      return error;
    };

    it.each(["hook", "wallet", "rpc"] as const)("passes that on, also if the app wrapped it: %s", async (at) => {
      for (const paid of ["unknown", "yes"] as const) {
        const code = paid === "yes" ? "paid_without_answer" : "payment_outcome_unknown";
        const inner = new Pq402AgentError(code, { paid, payment: { transaction: "check" } as AgentPayment });
        expect(await failing(at, inner)).toBe(inner);
        expect(await failing(at, new Error("The check failed", { cause: inner }))).toBe(inner);
        const bridge = new BridgePaymentError("Real money", paid, {} as PreparedBridgePayment);
        expect(await failing(at, bridge)).toMatchObject({ name: "Pq402AgentError", code, paid, cause: bridge });
      }
    });

    it("says that nothing was paid for any other error, and for an abort whose reason is another payment's error", async () => {
      const refusal = new Error("no");
      expect(await failing("hook", refusal)).toMatchObject({ code: "payment_not_made", paid: "no", cause: refusal });
      const other = new Pq402AgentError("payment_outcome_unknown", { paid: "unknown" });
      expect(await failing("hook", other, new AbortController())).toMatchObject({ code: "payment_not_made", paid: "no" });
    });
  });

  it("won't start with hooks that don't see these payments, or without an RPC server", () => {
    for (const name of ["review", "beforeSign", "onSigned"]) expect(() => agent({ [name]: () => undefined })).toThrow("don't see standard payments");
    expect(() => agent({ rpc: undefined })).toThrow("rpc");
  });

  it("prefers PQ402's own offer, and doesn't fall back to the standard one if that fails", async () => {
    const own = { ...offer(), network: NETWORK_MAINNET_BRIDGE, asset: "USDC", extra: { receiptPublicKey: "AA==" } };
    await expect(agent({}, { fetch: asking(own, offer()) })(`${ORIGIN}/a`)).rejects.toMatchObject({ code: "payment_not_made", paid: "no" });
    await expect(agent({}, { fetch: asking(own, offer()) })(`${ORIGIN}/a`, { method: "POST", body: "x" })).rejects.toMatchObject({ code: "body_not_supported" });
    expect(await received()).toBe(0n);
  });
});
