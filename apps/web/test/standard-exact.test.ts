import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { base58Decode, base58Encode, decodeHeaderJson, encodeHeaderJson, mainnetWalletFromSecretKey, MemoryPaymentStore, type FacilitatorRequest, type PaymentRequirements } from "@pq402xyz/sdk";
import { EXACT_USDC, NETWORK_SOLANA_DEVNET, NETWORK_SOLANA_MAINNET, prepareExactPayment } from "@pq402xyz/sdk/x402";
import { POST as settleRoute } from "@/app/api/v1/settle/route";
import { GET as discoveryRoute } from "@/app/api/v1/discovery/resources/route";
import { GET as supportedRoute } from "@/app/api/v1/supported/route";
import { POST as verifyRoute } from "@/app/api/v1/verify/route";
import { getFacilitator } from "@/lib/facilitator";
import { giveUseBack, resetPayMemory, takeUse } from "@/lib/pay-store";
import { resetRateLimiters, standardSettleTotalLimiter, standardTotalLimiter } from "@/lib/rate-limit";
import { standardExactSettings, standardExactSettler } from "@/lib/standard-exact";
import { wellKnown } from "@/lib/well-known";
import { DroppedAnswer, startSvmChain, type SvmChain } from "../../../tests/support/svm-chain";

const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const seed = (n: number) => new Uint8Array(32).fill(n);
const feePayer = mainnetWalletFromSecretKey(seed(61)).address;
const seller = mainnetWalletFromSecretKey(seed(62)).address;
const buyer = mainnetWalletFromSecretKey(seed(63));
const keyOf = (n: number) => base58Encode(Uint8Array.from([...seed(n), ...base58Decode(mainnetWalletFromSecretKey(seed(n)).address)]));
const SECRET = keyOf(61);
const RPC = "https://rpc.example/?api-key=hidden-rpc-key";
const NAME = "PQ402_STANDARD_X402_";
const good = { NETWORK: NETWORK_SOLANA_DEVNET as string, FEE_PAYER_KEY: SECRET, RPC_URL: RPC, PAY_TO: seller };
type Settings = Record<string, string>;
const named = (settings: Settings) => Object.fromEntries(Object.entries(settings).map(([name, value]) => [NAME + name, value]));

/** Whatever the computer that runs this has set, the routes see only these. */
function setUp(settings: Settings) {
  const none = ["NETWORK", "FEE_PAYER_KEY", "RPC_URL", "PAY_TO", "MAX_COMPUTE_UNITS", "MAX_COMPUTE_UNIT_PRICE", "DAILY_SETTLEMENTS", "MIN_USDC"].map((name) => [NAME + name, ""]);
  const others = ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "PQ402_MAINNET_RPC_URL", "PQ402_QAVVI_SPONSOR_MINT", "PQ402_QAVVI_SPONSOR_MIN_BALANCE", "VERCEL"].map((name) => [name, ""]);
  const keys = { PQ402_MLDSA44_SEED: Buffer.from(seed(1)).toString("base64"), PQ402_MLDSA65_SEED: Buffer.from(seed(3)).toString("base64"), PQ402_AUTO_AIRDROP: "false" };
  for (const [name, value] of Object.entries({ ...Object.fromEntries([...none, ...others]), ...keys, ...named(settings) })) vi.stubEnv(name, value as string);
  const state = globalThis as { __pq402Facilitator?: unknown; __pq402Payments?: unknown };
  delete state.__pq402Facilitator;
  delete state.__pq402Payments;
  resetRateLimiters();
  resetPayMemory();
}

const networks = async () => {
  const body = getFacilitator().getSupported();
  return body.kinds.map(({ network }) => network);
};
/** What `/supported` answers, which leaves out what can't settle now. */
const offered = async () => {
  const body = (await (await supportedRoute(new Request("https://pq402.com/api/v1/supported"))).json()) as { kinds: Array<{ network: string }>; signers: Record<string, string[]> };
  return [body.kinds.map(({ network }) => network), Object.keys(body.signers)];
};

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  log = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the settings", () => {
  it("are off by default, without a word in the log", async () => {
    setUp({});
    expect(standardExactSettings({})).toBeUndefined();
    expect(await networks()).toEqual(["solana-edgenet-pq"]);
    expect(getFacilitator().exact).toBeNull();
    expect(wellKnown(getFacilitator()).networks.map(({ network }) => network)).toEqual(["solana-edgenet-pq"]);
    expect(log).not.toHaveBeenCalled();
  });

  it("turn it on, with wallets named or with anyone spelled out", async () => {
    setUp(good);
    expect(await networks()).toEqual(["solana-edgenet-pq", NETWORK_SOLANA_DEVNET]);
    expect(getFacilitator().exact!.feePayer).toBe(feePayer);
    const body = JSON.stringify(getFacilitator().getSupported());
    for (const hidden of [SECRET, "hidden-rpc-key", "rpc.example"]) expect(body).not.toContain(hidden);
    expect(wellKnown(getFacilitator()).networks.at(-1)).toEqual({ network: NETWORK_SOLANA_DEVNET, schemes: ["exact"], assets: ["USDC"], realMoney: false, transferSignature: "Ed25519" });
    expect(standardExactSettings(named(good))).toMatchObject({ payTo: [seller], dailySettlements: 1_000 });
    expect(standardExactSettings(named({ ...good, PAY_TO: "*" }))!.payTo).toBeUndefined();
    expect(standardExactSettings(named({ ...good, PAY_TO: `${seller}, ${buyer.address}`, MAX_COMPUTE_UNITS: "90000" }))).toMatchObject({ payTo: [seller, buyer.address], maxComputeUnits: 90_000 });
  });

  it("take the key as solana-keygen writes it", () => {
    const pair = [...seed(61), ...new Uint8Array(32).fill(5)];
    expect(standardExactSettings(named({ ...good, FEE_PAYER_KEY: JSON.stringify(pair) }))!.feePayer).toEqual(Uint8Array.from(pair));
  });

  const mistakes: Array<[string, Settings]> = [
    ["no network", { ...good, NETWORK: "" }],
    ["another network", { ...good, NETWORK: "solana-mainnet-bridge" }],
    ["the key in the place of the network", { ...good, NETWORK: SECRET }],
    ["no key", { ...good, FEE_PAYER_KEY: "" }],
    ["a key that is cut short", { ...good, FEE_PAYER_KEY: SECRET.slice(0, -4) }],
    ["a wallet's address as the key", { ...good, FEE_PAYER_KEY: seller }],
    ["half a key", { ...good, FEE_PAYER_KEY: base58Encode(seed(61)) }],
    ["a base58 key whose halves don't match", { ...good, FEE_PAYER_KEY: base58Encode(Uint8Array.from([...seed(61), ...seed(5)])) }],
    ["a key that isn't base58", { ...good, FEE_PAYER_KEY: `${SECRET}0OIl` }],
    ["a key whose halves don't match", { ...good, FEE_PAYER_KEY: JSON.stringify([...seed(61), ...seed(5)]) }],
    ["a list that isn't bytes", { ...good, FEE_PAYER_KEY: "[1, 2, 999]" }],
    ["no RPC server", { ...good, RPC_URL: "" }],
    ["an RPC server without https", { ...good, RPC_URL: RPC.replace("https", "http") }],
    ["an RPC address that isn't one", { ...good, RPC_URL: "hidden-rpc-key" }],
    ["no sellers, which must not mean anyone", { ...good, PAY_TO: "" }],
    ["only commas for sellers", { ...good, PAY_TO: " , ," }],
    ["a seller that isn't a wallet", { ...good, PAY_TO: `${seller},nonsense` }],
    ["a star among sellers", { ...good, PAY_TO: `${seller},*` }],
    ["the fee payer as a seller", { ...good, PAY_TO: feePayer }],
    ["a limit of zero", { ...good, DAILY_SETTLEMENTS: "0" }],
    ["more compute units than the spec allows", { ...good, MAX_COMPUTE_UNITS: "400001" }],
    ["a higher priority fee than the spec allows", { ...good, MAX_COMPUTE_UNIT_PRICE: "5000001" }],
    ["a fee that isn't a whole number", { ...good, MAX_COMPUTE_UNIT_PRICE: "1.5" }],
    ["Mainnet without the shared store", { ...good, NETWORK: NETWORK_SOLANA_MAINNET }],
  ];
  it.each(mistakes)("with %s, only this is off, and the log gives nothing away", async (_name, settings) => {
    setUp(settings);
    expect(await networks()).toEqual(["solana-edgenet-pq"]);
    expect(log).toHaveBeenCalledTimes(1);
    const line = String(log.mock.calls[0]);
    expect(line).toContain("Standard x402 payments are off");
    for (const hidden of [SECRET, SECRET.slice(0, 12), "hidden-rpc-key", "rpc.example", "61,61"]) expect(line).not.toContain(hidden);
  });

  it("work on Mainnet with the shared store, apart from Bridge Mode", async () => {
    setUp({ ...good, NETWORK: NETWORK_SOLANA_MAINNET });
    vi.stubEnv("KV_REST_API_URL", "https://store.example");
    vi.stubEnv("KV_REST_API_TOKEN", "test");
    expect(await networks()).toEqual(["solana-edgenet-pq", NETWORK_SOLANA_MAINNET]);
    expect(log).not.toHaveBeenCalled();
  });

  it("and those of the review sponsor don't turn each other off", async () => {
    setUp(good);
    vi.stubEnv("PQ402_QAVVI_SPONSOR_MINT", "nonsense");
    vi.stubEnv("PQ402_QAVVI_SPONSOR_MIN_BALANCE", "1");
    expect(await networks()).toContain(NETWORK_SOLANA_DEVNET);
    expect(String(log.mock.calls)).toContain("review sponsor hook is off");
  });
});

/** The real route handlers, over LiteSVM behind an RPC server on this computer. The transactions run and move tokens. */
describe("the routes", () => {
  const usdc = EXACT_USDC[NETWORK_SOLANA_DEVNET];
  let chain: SvmChain;
  const terms: PaymentRequirements = { scheme: "exact", network: NETWORK_SOLANA_DEVNET, amount: "10000", asset: usdc, payTo: seller, maxTimeoutSeconds: 60, extra: { feePayer, transactionVersions: [0] } };
  const start = (settings: Settings = {}) => setUp({ ...good, RPC_URL: chain.url, ...settings });

  beforeEach(async () => {
    chain = await startSvmChain({ genesisHash: DEVNET_GENESIS });
    chain.airdrop(feePayer, 1_000_000_000n);
    chain.createMint({ address: usdc, decimals: 6 });
    await chain.createTokenAccount(buyer.address, usdc, 5_000_000n);
    await chain.createTokenAccount(seller, usdc, 0n);
    start();
  });
  afterEach(() => chain.close());

  /** The body that the x402 packages' `HTTPFacilitatorClient` sends. */
  async function pay(requirements = terms): Promise<FacilitatorRequest> {
    const resource = { url: "https://shop.example/report", description: "Report", mimeType: "application/json" };
    const answer = Response.json({}, { status: 402, headers: { "PAYMENT-REQUIRED": encodeHeaderJson({ x402Version: 2, resource, accepts: [requirements] }) } });
    const { header } = await prepareExactPayment(resource.url, answer, { wallet: buyer, network: NETWORK_SOLANA_DEVNET, rpc: chain.url, maxAmount: 1_000_000n });
    return { x402Version: 2, paymentPayload: decodeHeaderJson(header), paymentRequirements: requirements };
  }
  let visitors = 0;
  async function send(route: typeof settleRoute, body: unknown, ip = `198.51.100.${(visitors += 1) % 250}`) {
    const headers = { "content-type": "application/json", "x-forwarded-for": ip };
    const response = await route(new Request("https://pq402.com/api/v1/settle", { method: "POST", headers, body: JSON.stringify(body) }));
    return { status: response.status, headers: response.headers, body: (await response.json()) as Record<string, unknown> };
  }

  it("verify and settle a standard payment once, straight to the seller", async () => {
    const request = await pay();
    expect(await send(verifyRoute, request)).toMatchObject({ status: 200, body: { isValid: true, payer: buyer.address } });
    const before = chain.balance(feePayer);
    const settled = await send(settleRoute, request);
    expect(settled).toMatchObject({ status: 200, body: { success: true, payer: buyer.address, network: NETWORK_SOLANA_DEVNET, amount: "10000" } });
    expect(settled.body).not.toHaveProperty("receipt");
    expect(await chain.tokenBalance(seller, usdc)).toBe(10_000n);
    expect(await chain.tokenBalance(buyer.address, usdc)).toBe(4_990_000n);
    const fee = before - chain.balance(feePayer);
    expect(fee).toBeGreaterThan(0n);
    expect(fee).toBeLessThanOrEqual(20_000n);

    // The status and the body with `success` are what that client turns into an error with a reason.
    expect(await send(settleRoute, request)).toMatchObject({ status: 400, body: { success: false, errorReason: "duplicate_settlement" } });
    expect(await send(verifyRoute, request)).toMatchObject({ status: 400, body: { isValid: false, invalidReason: "duplicate_settlement" } });
    expect(await chain.tokenBalance(seller, usdc)).toBe(10_000n);
  });

  it("settle the same request only once when many arrive together", async () => {
    const request = await pay();
    const answers = await Promise.all(Array.from({ length: 8 }, () => send(settleRoute, request)));
    expect(answers.filter(({ body }) => body.success)).toHaveLength(1);
    expect(await chain.tokenBalance(seller, usdc)).toBe(10_000n);
  });

  it("refuse a seller who isn't on the list, and take anyone only if that is spelled out", async () => {
    const other = mainnetWalletFromSecretKey(seed(64)).address;
    await chain.createTokenAccount(other, usdc, 0n);
    const request = await pay({ ...terms, payTo: other });
    expect(await send(settleRoute, request)).toMatchObject({ status: 400, body: { errorReason: "pay_to_not_allowed" } });
    start({ PAY_TO: "*" });
    expect((await send(settleRoute, request)).body.success).toBe(true);
  });

  it("leave the network unsupported when it is off", async () => {
    const request = await pay();
    setUp({});
    expect(await send(verifyRoute, request)).toMatchObject({ status: 400, body: { isValid: false } });
    expect(await send(settleRoute, request)).toMatchObject({ status: 400, body: { success: false, transaction: "" } });
    expect(await chain.tokenBalance(seller, usdc)).toBe(0n);
  });

  it("never name the RPC server when it fails", async () => {
    const request = await pay();
    chain.onCall("simulateTransaction", () => { throw new DroppedAnswer(); });
    const { status, body } = await send(settleRoute, request);
    expect([status, body.errorReason]).toEqual([400, "solana_unavailable"]);
    expect(JSON.stringify(body)).not.toContain("127.0.0.1");
  });

  it("limit all callers together, and count only payments that would settle", async () => {
    // Junk doesn't use up the settlements.
    const request = await pay();
    const junk = structuredClone(request);
    junk.paymentRequirements.amount = junk.paymentPayload.accepted.amount = "20000";
    expect((await send(settleRoute, junk)).body.errorReason).toBe("invalid_exact_svm_payload_amount_mismatch");
    for (let i = 1; i < standardSettleTotalLimiter.limit; i += 1) standardSettleTotalLimiter.check("all");
    expect((await send(settleRoute, request)).body.success).toBe(true);
    const limited = await send(settleRoute, await pay());
    expect(limited).toMatchObject({ status: 429, body: { success: false, errorReason: "rate_limited" } });
    expect(limited.headers.get("retry-after")).toBe("60");
    expect(await chain.tokenBalance(seller, usdc)).toBe(10_000n);
  });

  it("aren't offered while the RPC server is down or the fee payer is empty, and the log says so once", async () => {
    expect((await offered())[0]).toContain(NETWORK_SOLANA_DEVNET);
    expect(log).not.toHaveBeenCalled();
    start({ RPC_URL: "https://127.0.0.1:1/" });
    for (let i = 0; i < 2; i += 1) for (const list of await offered()) expect(list).toEqual(["solana-edgenet-pq"]);
    expect(log).toHaveBeenCalledOnce();
    expect(String(log.mock.calls[0])).not.toContain("127.0.0.1");
    // Another fee payer, without SOL.
    start({ FEE_PAYER_KEY: keyOf(70) });
    log.mockClear();
    expect((await offered())[0]).toEqual(["solana-edgenet-pq"]);
    expect(String(log.mock.calls)).toContain(mainnetWalletFromSecretKey(seed(70)).address);
    start();
    expect((await offered())[0]).toContain(NETWORK_SOLANA_DEVNET);
  });

  it("aren't held up by a slow RPC server, and are offered once it has answered", async () => {
    let delay = 2_500;
    chain.onCall("getBalance", async ({ run }) => { await new Promise((resolve) => setTimeout(resolve, delay)); return run(); });
    const at = Date.now();
    // Nothing is known yet, so it doesn't promise anything.
    expect((await offered())[0]).toEqual(["solana-edgenet-pq"]);
    expect(Date.now() - at).toBeLessThan(2_000);
    expect(log).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect((await offered())[0]).toContain(NETWORK_SOLANA_DEVNET);
    // When it has to ask again, the last answer stays.
    delay = 3_000;
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 16_000 });
    expect((await offered())[0]).toContain(NETWORK_SOLANA_DEVNET);
    vi.useRealTimers();
  }, 20_000);

  it("are in the list of resources only if /supported has them", async () => {
    const kinds = async () => ((await (await discoveryRoute(new Request("https://pq402.com/api/v1/discovery/resources"))).json()) as { facilitator: { kinds: Array<{ network: string }> } }).facilitator.kinds.map(({ network }) => network);
    expect(await kinds()).toContain(NETWORK_SOLANA_DEVNET);
    start({ RPC_URL: "https://127.0.0.1:1/" });
    expect(await kinds()).toEqual(["solana-edgenet-pq"]);
  });

  it("of a seller without a share left don't use up the minute of the others", async () => {
    const other = mainnetWalletFromSecretKey(seed(64)).address;
    await chain.createTokenAccount(other, usdc, 0n);
    start({ PAY_TO: `${seller},${other}`, DAILY_SETTLEMENTS: "2" });
    expect((await send(settleRoute, await pay())).body.success).toBe(true);
    const more = await pay();
    for (let i = 0; i < standardSettleTotalLimiter.limit + 5; i += 1) expect((await send(settleRoute, more)).status).toBe(429);
    expect((await send(settleRoute, await pay({ ...terms, payTo: other }))).body.success).toBe(true);
  }, 30_000);

  it("give the share back, once, when a payment turns out to have expired", async () => {
    start({ PAY_TO: "*", DAILY_SETTLEMENTS: "10" });
    const settler = () => standardExactSettler({ ...standardExactSettings()!, confirmTimeoutMs: 300 }, store, true);
    const store = new MemoryPaymentStore();
    chain.onCall("sendTransaction", () => "accepted");
    const [lost, other] = [await pay(), await pay()];
    expect(await settler().settle(lost)).toMatchObject({ errorReason: "settlement_pending" });
    // One payment a day for each seller.
    expect(await settler().settle(other)).toMatchObject({ errorReason: "rate_limited" });
    chain.expireBlockhash();
    chain.expireBlockhash();
    await Promise.all([1, 2, 3].map(() => settler().settle(lost)));
    chain.onCall("sendTransaction", null);
    expect(await settler().settle(await pay())).toMatchObject({ success: true });
    expect(await settler().settle(await pay())).toMatchObject({ errorReason: "rate_limited" });
  });

  it("give back what they took, although the settings count by other names by now", async () => {
    start({ PAY_TO: "*", DAILY_SETTLEMENTS: "10" });
    const store = new MemoryPaymentStore();
    const settler = () => standardExactSettler({ ...standardExactSettings()!, confirmTimeoutMs: 300 }, store, true);
    const used = () => [...(globalThis as unknown as { __pq402Pay: { values: Map<string, { value: string }> } }).__pq402Pay.values].filter(([key]) => key.includes("standard-x402")).map(([, { value }]) => value);
    chain.onCall("sendTransaction", () => "accepted");
    const named = await pay();
    vi.stubEnv("PQ402_STANDARD_X402_PAY_TO", seller);
    expect(await settler().settle(named)).toMatchObject({ errorReason: "settlement_pending" });
    expect(used()).toEqual(["1"]);
    chain.expireBlockhash();
    chain.expireBlockhash();
    vi.stubEnv("PQ402_STANDARD_X402_PAY_TO", "*");
    expect(await settler().settle(named)).toMatchObject({ errorReason: "invalid_exact_svm_transaction_failed" });
    expect(used()).toEqual(["0"]);
  });

  it("never count below zero", async () => {
    const at = Date.now();
    for (let i = 0; i < 3; i += 1) await giveUseBack("test", 60, at);
    expect([await takeUse("test", 1, 60, at), await takeUse("test", 1, 60, at)]).toEqual([true, false]);
  });

  it("give back the part of the day too when a payment turns out to have expired", async () => {
    start({ PAY_TO: "*", DAILY_SETTLEMENTS: "1" });
    const settler = standardExactSettler({ ...standardExactSettings()!, confirmTimeoutMs: 300 }, new MemoryPaymentStore(), true);
    chain.onCall("sendTransaction", () => "accepted");
    const lost = await pay();
    expect(await settler.settle(lost)).toMatchObject({ errorReason: "settlement_pending" });
    chain.expireBlockhash();
    chain.expireBlockhash();
    expect(await settler.settle(lost)).toMatchObject({ errorReason: "invalid_exact_svm_transaction_failed" });
    chain.onCall("sendTransaction", null);
    // The day has room for one payment, whoever the seller is.
    const other = mainnetWalletFromSecretKey(seed(64)).address;
    await chain.createTokenAccount(other, usdc, 0n);
    expect(await settler.settle(await pay({ ...terms, payTo: other }))).toMatchObject({ success: true });
  });

  it("don't wait for a silent RPC server for as long as a route may take", async () => {
    const settler = standardExactSettler(standardExactSettings()!, new MemoryPaymentStore(), true);
    const request = await pay();
    chain.onCall("simulateTransaction", () => new Promise(() => undefined));
    const at = Date.now();
    expect(await settler.settle(request)).toMatchObject({ errorReason: "solana_unavailable", transaction: "" });
    expect(Date.now() - at).toBeLessThan(12_000);
  });

  it("give the share back if the minute is used up, or the store fails before the day is taken", async () => {
    start({ PAY_TO: "*", DAILY_SETTLEMENTS: "10" });
    vi.stubEnv("KV_REST_API_URL", "https://store.example");
    vi.stubEnv("KV_REST_API_TOKEN", "test");
    const uses = new Map<string, number>();
    let isDown = true;
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (new URL(input instanceof Request ? input.url : input).origin !== "https://store.example") return real(input, init);
      const [command, key, value] = JSON.parse(String(init!.body)) as [string, string, string];
      if (isDown && /standard-x402:\d+$/.test(key)) return new Response("", { status: 500 });
      if (command === "INCRBY") uses.set(key, (uses.get(key) ?? 0) + Number(value));
      return Response.json({ result: command === "INCRBY" ? uses.get(key) : "OK" });
    });
    const settler = standardExactSettler(standardExactSettings()!, new MemoryPaymentStore(), true);
    const request = await pay();
    expect(await settler.settle(request)).toMatchObject({ errorReason: "payment_store_unavailable", transaction: "" });
    expect([...uses.values()]).toEqual([0]);
    isDown = false;
    while (standardSettleTotalLimiter.check("all").allowed);
    expect(await settler.settle(request)).toMatchObject({ errorReason: "rate_limited" });
    expect([...uses.values()]).toEqual([0, 0]);
    standardSettleTotalLimiter.reset();
    expect(await settler.settle(request)).toMatchObject({ success: true });
    expect([...uses.values()]).toEqual([1, 1]);
  });

  it("from an empty wallet use one check, however often they come, and one address has a small part", async () => {
    const request = await pay();
    await chain.createTokenAccount(buyer.address, usdc, 0n);
    const junk = await pay();
    for (let i = 0; i < standardTotalLimiter.limit + 5; i += 1) expect((await send(i % 2 ? verifyRoute : settleRoute, junk)).status).toBe(400);
    await chain.createTokenAccount(buyer.address, usdc, 5_000_000n);
    expect((await send(settleRoute, request)).body.success).toBe(true);
    // Another payment each time, all from one address.
    const statuses = [];
    for (let i = 0; i < 25; i += 1) statuses.push((await send(verifyRoute, await pay(), "203.0.113.9")).status);
    expect(statuses).toEqual([...Array<number>(20).fill(200), ...Array<number>(5).fill(429)]);
    // The part is one for both routes.
    expect(await send(settleRoute, await pay(), "203.0.113.9")).toMatchObject({ status: 429, body: { errorReason: "rate_limited" } });
    expect((await send(verifyRoute, await pay())).status).toBe(200);
  }, 30_000);

  it("don't let junk use up the checks of everyone", async () => {
    const request = await pay();
    const junk = structuredClone(request);
    junk.paymentRequirements.amount = junk.paymentPayload.accepted.amount = "20000";
    const forged = structuredClone(request);
    const wire = Buffer.from((forged.paymentPayload.payload as { transaction: string }).transaction, "base64");
    wire[70]! ^= 1;
    (forged.paymentPayload.payload as { transaction: string }).transaction = wire.toString("base64");
    for (let i = 0; i < standardTotalLimiter.limit; i += 1) {
      for (const route of [settleRoute, verifyRoute]) expect((await send(route, i % 2 ? junk : forged, `203.0.113.${i % 200}`)).status).toBe(400);
    }
    expect((await send(settleRoute, request)).body.success).toBe(true);
  }, 30_000);

  it("read no more than 128 KB of a request, whatever it is for", async () => {
    const huge = { ...(await pay()), filler: "x".repeat(131_072) };
    expect(await send(settleRoute, huge)).toMatchObject({ status: 413, body: { success: false, errorReason: "body_too_large" } });
    expect(await send(verifyRoute, huge)).toMatchObject({ status: 413, body: { isValid: false, invalidReason: "body_too_large" } });
    expect((await send(settleRoute, { ...huge, filler: "x".repeat(120_000) })).body.success).toBe(true);
  });

  it("charge a seller's own share for payments that fail on the chain, and give nothing back", async () => {
    const other = mainnetWalletFromSecretKey(seed(64)).address;
    await chain.createTokenAccount(other, usdc, 0n);
    start({ PAY_TO: `${seller},${other}`, DAILY_SETTLEMENTS: "6" });
    // The buyer moves the money away between the simulation and the block, then back.
    chain.onCall("sendTransaction", async ({ params, run }) => {
      (params[1] as { skipPreflight: boolean }).skipPreflight = true;
      await chain.createTokenAccount(buyer.address, usdc, 0n);
      const answer = await run();
      await chain.createTokenAccount(buyer.address, usdc, 5_000_000n);
      return answer;
    });
    const before = chain.balance(feePayer);
    const results = [];
    for (let i = 0; i < 8; i += 1) results.push((await send(settleRoute, await pay())).body);
    expect(results.map(({ errorReason }) => errorReason)).toEqual([...Array<string>(3).fill("invalid_exact_svm_transaction_failed"), ...Array<string>(5).fill("rate_limited")]);
    for (const { transaction } of results.slice(0, 3)) expect(transaction).not.toBe("");
    expect(before - chain.balance(feePayer)).toBeLessThanOrEqual(3n * 20_000n);
    chain.onCall("sendTransaction", null);
    for (let i = 0; i < 3; i += 1) expect((await send(settleRoute, await pay({ ...terms, payTo: other }))).body.success).toBe(true);
  });

  it("don't let one small balance use up a seller's day with payments that can't all land", async () => {
    start({ DAILY_SETTLEMENTS: "3" });
    await chain.createTokenAccount(buyer.address, usdc, 10_000n);
    const requests = [];
    for (let i = 0; i < 6; i += 1) requests.push(await pay());
    const results = await Promise.all(requests.map((request) => send(settleRoute, request)));
    expect(results.filter(({ body }) => body.success)).toHaveLength(1);
    expect(results.filter(({ body }) => body.errorReason === "settlement_pending")).toHaveLength(0);
    await chain.createTokenAccount(buyer.address, usdc, 5_000_000n);
    expect((await send(settleRoute, await pay())).body.success).toBe(true);
  }, 20_000);

  it("limit the checks, which read the RPC server", async () => {
    const request = await pay();
    for (let i = 1; i < standardTotalLimiter.limit; i += 1) standardTotalLimiter.check("all");
    expect((await send(verifyRoute, request)).status).toBe(200);
    const calls = chain.calls.length;
    expect(await send(verifyRoute, request)).toMatchObject({ status: 429, body: { isValid: false, invalidReason: "rate_limited" } });
    expect(await send(settleRoute, request)).toMatchObject({ status: 429, body: { success: false } });
    expect(chain.calls).toHaveLength(calls);
  });

  it("still limit each caller", async () => {
    let last = 0;
    for (let i = 0; i < 31; i += 1) last = (await send(settleRoute, { paymentRequirements: terms }, "203.0.113.5")).status;
    expect(last).toBe(429);
    expect((await send(settleRoute, await pay(), "203.0.113.6")).body.success).toBe(true);
  });

  it("give a pending payment its answer although every limit for new ones is used up", async () => {
    start({ DAILY_SETTLEMENTS: "1" });
    chain.onCall("getSignatureStatuses", () => { throw new DroppedAnswer(); });
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    const request = await pay();
    const asked = send(settleRoute, request);
    // Skips the wait for a confirmation that doesn't come.
    const skip = setInterval(() => vi.setSystemTime(Date.now() + 5_000), 100);
    expect(await asked).toMatchObject({ status: 400, body: { errorReason: "settlement_pending" } });
    clearInterval(skip);
    vi.useRealTimers();
    chain.onCall("getSignatureStatuses", null);
    while (standardSettleTotalLimiter.check("all").allowed);
    expect((await send(settleRoute, await pay())).status).toBe(429);
    expect(await send(settleRoute, request)).toMatchObject({ status: 200, body: { success: true } });
  });

  it("refuse dust, and don't let one seller use up the day of another", async () => {
    expect(await send(settleRoute, await pay({ ...terms, amount: "9999" }))).toMatchObject({ status: 400, body: { errorReason: "amount_below_minimum" } });
    const other = mainnetWalletFromSecretKey(seed(64)).address;
    await chain.createTokenAccount(other, usdc, 0n);
    start({ PAY_TO: `${seller},${other}`, DAILY_SETTLEMENTS: "4" });
    const results = [];
    for (let i = 0; i < 3; i += 1) results.push((await send(settleRoute, await pay())).status);
    expect(results).toEqual([200, 200, 429]);
    expect((await send(settleRoute, await pay({ ...terms, payTo: other }))).status).toBe(200);
  });

  it("count many copies of one payment once", async () => {
    start({ DAILY_SETTLEMENTS: "3" });
    const request = await pay();
    await Promise.all(Array.from({ length: 6 }, () => send(settleRoute, request)));
    const results = [];
    for (let i = 0; i < 3; i += 1) results.push((await send(settleRoute, await pay())).status);
    expect(results).toEqual([200, 200, 429]);
  });

  it("repeat a success to the seller that got it, and to nobody else", async () => {
    const request = { ...(await pay()), attempt: "a secret of the seller" };
    const { body } = await send(settleRoute, request);
    expect(await send(settleRoute, request)).toMatchObject({ status: 200, body: { success: true, transaction: body.transaction } });
    expect(await send(settleRoute, { ...request, attempt: "a guess" })).toMatchObject({ status: 400, body: { errorReason: "duplicate_settlement" } });
  });

  it("stop at the limit for the day", async () => {
    start({ DAILY_SETTLEMENTS: "2" });
    const results = [];
    for (let i = 0; i < 3; i += 1) results.push((await send(settleRoute, await pay())).status);
    expect(results).toEqual([200, 200, 429]);
    expect(await chain.tokenBalance(seller, usdc)).toBe(20_000n);
  });
});
