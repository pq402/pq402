import { beforeEach, describe, expect, it } from "vitest";
import {
  agentFromKeypair,
  base58Encode,
  blake3Hash,
  bridgeAuthorizationBytes,
  bridgeFetch,
  buildBridgeTransaction,
  BridgePaymentError,
  checkSignedBridgeTransaction,
  createFacilitator,
  createPaymentPayload,
  createPaywall,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  mainnetWalletFromSecretKey,
  MemoryPaymentStore,
  NETWORK_EDGENET_PQ,
  NETWORK_MAINNET_BRIDGE,
  PAY_TO_SPLITS,
  preparePayment,
  recoverReceipt,
  RedisRestPaymentStore,
  RpcError,
  SCHEME_EXACT_SPLIT,
  sendPayment,
  signBridgeAuthorization,
  bytesToBase64,
  bytesToHex,
  signMlDsa65,
  verifyDeliveryReceipt,
  verifyReceipt,
  type BridgeAuthorizationFields,
  type Facilitator,
  type FacilitatorRequest,
  type PaymentStore,
  type PreparedBridgePayment,
  type PreparedPayment,
  type RecoverResult,
  type SettlementStore,
  type SignedBridgeAuthorization,
  type SignedDeliveryReceipt,
} from "../src/index.js";
import { hashTerms, openRecord, type SettlementRecord } from "../src/facilitator/settlements.js";
import type { SignatureStatus } from "../src/solana/rpc.js";
import { FakeMainnet } from "./fake-mainnet.js";
import { FakeRpc } from "./fake-rpc.js";

const DAY = 86_400_000;
const fill = (n: number) => new Uint8Array(32).fill(n);
const facilitatorKeypair = deriveMlDsa44Keypair(fill(1));
const feePayer = agentFromKeypair(facilitatorKeypair);
const keys = { mldsa44: { ...feePayer, keypair: facilitatorKeypair }, mldsa65: deriveMlDsa65Keypair(fill(2)), ephemeral: false };
const agent = agentFromKeypair(deriveMlDsa44Keypair(fill(3)));
const buyer = mainnetWalletFromSecretKey(fill(21));
const seller = mainnetWalletFromSecretKey(fill(22)).address;
const partner = mainnetWalletFromSecretKey(fill(23)).address;
const authorizationKey = deriveMlDsa65Keypair(fill(24));
const RESOURCE = "https://shop.test/private-report?id=1";
const API = "https://facilitator.test/api/v1";
const ORDER = "ab".repeat(32);

/** A chain whose last transaction can be made to fail or to show up late. */
class Chain extends FakeRpc {
  status: SignatureStatus | null | undefined;
  down = false;
  onConfirm: (() => Promise<void>) | null = null;
  private landedAt = time;
  override blockTime: () => number | null = () => Math.floor(this.landedAt / 1000);
  override async sendTransaction(wire: Uint8Array) {
    const id = await super.sendTransaction(wire);
    this.landedAt = time;
    return id;
  }
  override async getSignatureStatus(id: string) {
    if (this.down) throw new Error("https://rpc.test/?api-key=secret is down");
    return this.status === undefined ? super.getSignatureStatus(id) : this.status;
  }
  override async confirm(id: string) {
    await this.onConfirm?.();
    return super.confirm(id);
  }
}

/** An Upstash-compatible server in memory. It runs the compare and swap as the script says. */
class FakeRedis {
  readonly data = new Map<string, { value: string; until: number }>();
  readonly commands: string[][] = [];
  fail: (command: string[]) => boolean = () => false;
  hang: (command: string[]) => boolean = () => false;
  /** Carries the command out twice, as a proxy may, and answers the second time. */
  repeat: (command: string[]) => boolean = () => false;
  /** Carries the command out and loses its answer. */
  lose: (command: string[]) => boolean = () => false;
  constructor(private readonly now: () => number) {}
  get(key: string) {
    const entry = this.data.get(key);
    return entry && entry.until > this.now() ? entry.value : null;
  }
  readonly fetch = (async (_url, init) => {
    const sent = JSON.parse(String(init!.body)) as string[];
    // A script that only reads, which goes to the server that takes the writes.
    const command = sent[0] === "EVAL" && sent.length === 4 ? ["GET", sent[3]!] : sent;
    this.commands.push(command);
    if (this.hang(command)) return new Promise<Response>(() => undefined);
    if (this.fail(command)) return new Response(null, { status: 500 });
    if (this.repeat(command)) this.run(command);
    const result = this.run(command);
    return this.lose(command) ? new Response(null, { status: 502 }) : Response.json({ result });
  }) as typeof fetch;
  private set(key: string, value: string, seconds: string) {
    this.data.set(key, { value, until: this.now() + Number(seconds) * 1000 });
  }
  private run([name, ...args]: string[]): unknown {
    if (name === "GET") return this.get(args[0]!);
    if (name === "DEL") return Number(this.data.delete(args[0]!));
    if (name === "SET") {
      expect(args.slice(2, 4)).toEqual(["NX", "EX"]);
      if (this.get(args[0]!) !== null) return null;
      this.set(args[0]!, args[1]!, args[4]!);
      return "OK";
    }
    const [script, count, key, from, to, seconds] = args as [string, string, string, string, string, string];
    expect([name, count]).toEqual(["EVAL", "1"]);
    expect(script).toContain("redis.call('GET', KEYS[1])");
    if ((this.get(key) ?? "") !== from) return 0;
    if (to === "") this.data.delete(key);
    else this.set(key, to, seconds);
    return 1;
  }
}

let time: number;
let chain: Chain;
let mainnet: FakeMainnet;
let redis: FakeRedis;
let store: SettlementStore;

const makeStore = { memory: () => new MemoryPaymentStore({ now: () => time }), redis: () => new RedisRestPaymentStore({ url: "https://redis.test", token: "t", fetch: redis.fetch }) };
const server = (over: { store?: PaymentStore; rpc?: Chain } = {}) =>
  createFacilitator({ keys, rpc: over.rpc ?? chain, store: over.store ?? store, mainnetRpc: mainnet.rpc(), payTo: seller, autoAirdrop: false, now: () => new Date(time) });

beforeEach(() => {
  time = Date.now();
  chain = new Chain();
  mainnet = new FakeMainnet();
  mainnet.sol.set(buyer.address, 1_000_000_000n);
  redis = new FakeRedis(() => time);
  store = makeStore.memory();
});

type Terms = FacilitatorRequest["paymentRequirements"];
const edgenetTerms = (over: Partial<Terms> = {}): Terms => ({
  scheme: "exact", network: NETWORK_EDGENET_PQ, amount: "1000", asset: "SOL", payTo: seller, maxTimeoutSeconds: 60, ...over,
  extra: { feePayer: base58Encode(feePayer.address), feePayerPublicKey: bytesToBase64(feePayer.publicKey), feePayerBump: feePayer.bump, recentBlockhash: base58Encode(fill(5)), ...over.extra },
});
async function edgenetPayment(over: Partial<Terms> = {}): Promise<FacilitatorRequest> {
  const requirements = edgenetTerms(over);
  const paymentPayload = await createPaymentPayload({ required: { x402Version: 2, resource: { url: RESOURCE }, accepts: [requirements] }, requirements, keys: { agent } });
  // The seller names the order. Clients check its text, which this test doesn't need.
  return withTerms({ x402Version: 2, paymentPayload, paymentRequirements: requirements }, { extra: { ...requirements.extra, orderDigest: ORDER } });
}
const withTerms = (request: FacilitatorRequest, over: Partial<Terms>): FacilitatorRequest => {
  const copy = structuredClone(request);
  copy.paymentRequirements = { ...copy.paymentRequirements, ...over };
  copy.paymentPayload.accepted = copy.paymentRequirements;
  return copy;
};
const withResource = (request: FacilitatorRequest, url: string): FacilitatorRequest => ({ ...request, paymentPayload: { ...request.paymentPayload, resource: { url } } });
const splits = [{ payTo: seller, bps: 9_000, amount: "900000" }, { payTo: partner, bps: 1_000, amount: "100000" }];

/** A seller of real reports, and its facilitator behind the same `fetch`. */
function shopWith(facilitator: Facilitator, lose: (url: string) => boolean = () => false) {
  let served = 0;
  const paywall = createPaywall({ networks: [NETWORK_MAINNET_BRIDGE], payTo: seller, priceLamports: 1_000_000n, facilitator });
  const free = createPaywall({ networks: [NETWORK_EDGENET_PQ], payTo: seller, priceLamports: 1_000n, facilitator });
  const sent: Array<{ url: string; body: unknown }> = [];
  const fetchImpl = (async (input, init) => {
    const url = String(input);
    if (init?.body) sent.push({ url, body: JSON.parse(String(init.body)) });
    if (url === `${API}/status`) return Response.json(await facilitator.getStatus());
    if (url === `${API}/settle/recover`) return Response.json(await facilitator.recoverReceipt(JSON.parse(String(init!.body)) as FacilitatorRequest));
    const answer = await (url.includes("edgenet") ? free : paywall)(new Request(url, init), () => {
      served += 1;
      return Response.json({ secret: "report" });
    });
    if (init?.body && lose(url)) throw new TypeError("socket hang up");
    return answer;
  }) as typeof fetch;
  return { fetch: fetchImpl, sent, served: () => served };
}

/** A finalized Mainnet transfer with its authorization, not settled yet. */
async function mainnetPayment(over: { bindTransaction?: boolean } = {}): Promise<{ payment: PreparedBridgePayment; request: FacilitatorRequest }> {
  const shop = shopWith(server({ store: new MemoryPaymentStore() }), () => true);
  const lost = await bridgeFetch(RESOURCE, undefined, { wallet: buyer, authorizationKey, rpc: mainnet.rpc(), maxLamports: 1_000_000n, api: API, fetch: shop.fetch, ...over }).catch((error: unknown) => error);
  expect(lost).toBeInstanceOf(BridgePaymentError);
  const { payment } = lost as BridgePaymentError;
  return { payment, request: structuredClone({ x402Version: 2, paymentPayload: payment.payload, paymentRequirements: payment.terms }) as FacilitatorRequest };
}

/** An authorization with any fields, and a landed transfer that names it. */
async function customMainnet(fields: { splits?: typeof splits; order?: string }): Promise<FacilitatorRequest> {
  const authorization = signBridgeAuthorization(
    { payTo: seller, amount: "1000000", asset: "SOL", resource: RESOURCE, nonce: "AAAAAAAAAAAAAAAAAAAAAA==", expiresAt: new Date(time + 600_000).toISOString(), ...fields },
    authorizationKey,
  );
  const transfer = { payTo: seller, asset: "SOL", amount: 1_000_000n, splits: fields.splits, authorizationHash: authorization.hash };
  const wire = await buyer.signTransaction(buildBridgeTransaction({ ...transfer, payer: buyer.address, recentBlockhash: base58Encode(fill(8)) }));
  await mainnet.rpc().sendTransaction(wire);
  const checked = checkSignedBridgeTransaction(wire, transfer);
  if ("reason" in checked) throw new Error(checked.reason);
  const requirements: Terms = {
    scheme: fields.splits ? SCHEME_EXACT_SPLIT : "exact", network: NETWORK_MAINNET_BRIDGE, amount: "1000000", asset: "SOL", payTo: fields.splits ? PAY_TO_SPLITS : seller, maxTimeoutSeconds: 60,
    extra: { ...(fields.splits && { splits: fields.splits }), ...(fields.order && { orderDigest: fields.order }) },
  };
  return { x402Version: 2, paymentRequirements: requirements, paymentPayload: { x402Version: 2, resource: { url: RESOURCE }, accepted: requirements, payload: { mode: NETWORK_MAINNET_BRIDGE, transaction: checked.transaction, authorization } } };
}

/** The same, with values that the SDK doesn't sign and another client could have. */
async function oddMainnet({ expiresAt, amount, resource, price }: { expiresAt?: unknown; amount?: unknown; resource?: { url: unknown }; price?: unknown }) {
  const request = await customMainnet({});
  const { authorization } = bridgeBody(request);
  const fields = { ...authorization.fields, ...(expiresAt !== undefined && { expiresAt }), ...(amount !== undefined && { amount }), ...(resource && { resource: resource.url }) } as BridgeAuthorizationFields;
  const message = bridgeAuthorizationBytes(fields);
  const signature = bytesToBase64(signMlDsa65(message, authorizationKey.secretKey, { context: new TextEncoder().encode("pq402-mainnet-bridge") }));
  const signed = { ...authorization, fields, signature, hash: bytesToHex(blake3Hash(message)) };
  const transfer = { payTo: seller, asset: "SOL", amount: 1_000_000n, authorizationHash: signed.hash };
  const wire = await buyer.signTransaction(buildBridgeTransaction({ ...transfer, payer: buyer.address, recentBlockhash: base58Encode(fill(9)) }));
  const checked = checkSignedBridgeTransaction(wire, transfer);
  if ("reason" in checked) throw new Error(checked.reason);
  await mainnet.rpc().sendTransaction(wire);
  Object.assign(bridgeBody(request), { authorization: signed, transaction: checked.transaction });
  if (resource) request.paymentPayload.resource = resource as { url: string };
  // As it arrives over HTTP.
  return JSON.parse(JSON.stringify(price === undefined ? request : withTerms(request, { amount: price as string }))) as FacilitatorRequest;
}

const receiptOf = (result: RecoverResult): SignedDeliveryReceipt => {
  if (!result.recovered) throw new Error(result.errorReason);
  return result.receipt;
};
const reasonOf = (result: RecoverResult) => (result.recovered ? "recovered" : result.errorReason);
const bridgeBody = (request: FacilitatorRequest) => request.paymentPayload.payload as { transaction: string; authorization: SignedBridgeAuthorization };

describe("odd values", () => {
  const cases: Array<[string, Parameters<typeof oddMainnet>[0], string]> = [
    ["a time without a zone", { expiresAt: "2099-12-26T12:00:00" }, "authorization_expired"],
    ["a day without a time", { expiresAt: "2099-12-26" }, "authorization_expired"],
    ["February 30", { expiresAt: "2099-02-30T00:00:00.000Z" }, "authorization_expired"],
    ["an HTTP date", { expiresAt: "Sat, 26 Dec 2099 12:00:00 GMT" }, "authorization_expired"],
    ["a price as a number", { price: 1_000_000 }, "invalid_payload"],
    ["a signed amount as a number", { amount: 1_000_000 }, "invalid_authorization"],
    ["no URL", { resource: { url: undefined } }, "resource_mismatch"],
    ["the URL null", { resource: { url: null } }, "resource_mismatch"],
    ["a URL as a number", { resource: { url: 7 } }, "invalid_payload"],
  ];

  it.each(cases)("%s: a Mainnet transfer that was sent settles, and its receipt can be recovered", async (_, odd) => {
    const request = await oddMainnet(odd);
    expect(await server().verify(request)).toMatchObject({ isValid: true });
    const settled = await server().settle(request);
    expect(settled).toMatchObject({ success: true, amount: "1000000", receipt: { fields: { amount: "1000000" } } });
    expect(await server().recoverReceipt(request)).toMatchObject({ recovered: true, reissued: false });
    expect(JSON.stringify(receiptOf(await server().recoverReceipt(request)))).toBe(JSON.stringify(settled.receipt));
    if (!odd.resource) expect(verifyReceipt(settled.receipt, { trustedKeys: keys.mldsa65.publicKey }).valid).toBe(true);
  });

  it.each(cases)("%s: is refused before a transfer is sent", async (_, odd, reason) => {
    const request = await oddMainnet(odd);
    delete (bridgeBody(request) as { transaction?: string }).transaction;
    expect(await server().verify(request)).toMatchObject({ isValid: false, invalidReason: reason });
    expect(await server().settle(request)).toMatchObject({ success: false, errorReason: reason });
  });

  it("a sent transfer isn't refused for the form of its URL, and a scheme that nobody knows claims nothing", async () => {
    const request = await oddMainnet({ resource: { url: 7 } });
    for (const scheme of [7, null, { a: 1 }, ["exact"], "other"]) {
      const answer = await server().settle(withTerms(request, { scheme: scheme as "exact" }));
      // The seller's terms can't be read then, as in 0.10.1. The transfer can still settle with the right ones.
      expect(answer).toMatchObject({ success: false, errorReason: "invalid_payload", errorMessage: expect.stringContaining("Unsupported payment scheme") });
    }
    expect(await server().settle(request)).toMatchObject({ success: true });
  });

  it("a date that can't be read is refused after a transfer too", async () => {
    expect((await server().settle(await oddMainnet({ expiresAt: "soon" }))).errorReason).toBe("authorization_expired");
  });

  it.each([
    ["price", (request: FacilitatorRequest) => withTerms(request, { amount: 1000 as unknown as string })],
    ["price in a list", (request: FacilitatorRequest) => withTerms(request, { amount: ["1000"] as unknown as string })],
    ["URL", (request: FacilitatorRequest) => withResource(request, 7 as unknown as string)],
  ])("Edgenet: refuses a wrong %s before anything is sent", async (_, change) => {
    const request = change(await edgenetPayment());
    expect(await server().verify(request)).toMatchObject({ isValid: false, invalidReason: "invalid_payload" });
    expect(await server().settle(request)).toMatchObject({ success: false, errorReason: "invalid_payload" });
    expect(reasonOf(await server().recoverReceipt(request))).toBe("invalid_payload");
    expect(chain.sent).toHaveLength(0);
  });
});

describe.each(["memory", "redis"] as const)("a lost receipt, with the %s store", (kind) => {
  beforeEach(() => { store = makeStore[kind](); });

  it.each(["edgenet", "mainnet"] as const)("is returned byte for byte, on %s, by any server that shares the store", async (network) => {
    const request = network === "edgenet" ? await edgenetPayment() : (await mainnetPayment({ bindTransaction: true })).request;
    const settled = await server().settle(request);
    expect(settled.success).toBe(true);
    time += 3_600_000;
    const result = await server().recoverReceipt(request);
    expect(result).toEqual({ recovered: true, reissued: false, receipt: settled.receipt, transaction: settled.transaction, network: settled.network });
    expect(JSON.stringify(receiptOf(result).fields.settledAt)).toBe(JSON.stringify(settled.receipt!.fields.settledAt));
    expect(verifyDeliveryReceipt(receiptOf(result), keys.mldsa65.publicKey).valid).toBe(true);
  });

  it.each(["edgenet", "mainnet"] as const)("never makes a used payment good again, on %s", async (network) => {
    const request = network === "edgenet" ? await edgenetPayment() : (await mainnetPayment()).request;
    const facilitator = server();
    expect((await facilitator.settle(request)).success).toBe(true);
    const again = async () => expect(await facilitator.settle(request)).toMatchObject({ success: false, errorReason: "transaction_replayed" });
    await again();
    const result = await facilitator.recoverReceipt(request);
    // Code that treats this as the answer of `settle` finds no success in it.
    expect(result).not.toHaveProperty("success");
    await again();
    expect((await facilitator.settle(request)).receipt).toBeUndefined();
    expect(chain.sent).toHaveLength(network === "edgenet" ? 1 : 0);
  });

  it("stays consistent when settlements and recoveries run at once", async () => {
    for (const request of [await edgenetPayment(), (await mainnetPayment()).request]) {
      const work = Array.from({ length: 12 }, async (_, i) => (i % 2 ? server().settle(request) : server().recoverReceipt(request)));
      const results = await Promise.all(work);
      const settled = results.filter((item) => "success" in item && item.success) as Array<{ receipt: SignedDeliveryReceipt }>;
      expect(settled).toHaveLength(1);
      for (const item of results) if ("recovered" in item && item.recovered) expect(item.receipt).toEqual(settled[0]!.receipt);
      expect(receiptOf(await server().recoverReceipt(request))).toEqual(settled[0]!.receipt);
    }
    expect(chain.sent).toHaveLength(1);
  });

  it("gives a settlement the receipt that a recovery has already handed out", async () => {
    const request = await edgenetPayment();
    let early: RecoverResult | undefined;
    // The transfer has landed, and the settlement is still waiting to hear so.
    chain.onConfirm = async () => void (early ??= await server().recoverReceipt(request));
    const settled = await server().settle(request);
    expect(early).toMatchObject({ recovered: true, reissued: true });
    expect(settled).toMatchObject({ success: true, receipt: receiptOf(early!) });
  });

  it("expires with the claim", async () => {
    const edgenet = await edgenetPayment();
    const { request: bridge } = await mainnetPayment();
    await server().settle(edgenet);
    await server().settle(bridge);
    time += DAY - 1_000;
    expect(reasonOf(await server().recoverReceipt(edgenet))).toBe("recovered");
    time += 2_000;
    expect(reasonOf(await server().recoverReceipt(edgenet))).toBe("receipt_not_found");
    expect(reasonOf(await server().recoverReceipt(bridge))).toBe("recovered");
    time += DAY;
    expect(reasonOf(await server().recoverReceipt(bridge))).toBe("receipt_not_found");
  });
});

describe("who gets a receipt", () => {
  it("needs the authorization, not only the public Mainnet signature, and says nothing more without it", async () => {
    const request = await customMainnet({ order: ORDER });
    expect((await server().settle(request)).success).toBe(true);
    const { transaction, authorization } = bridgeBody(request);
    const thiefKey = deriveMlDsa65Keypair(fill(99));
    const forged = signBridgeAuthorization({ ...authorization.fields }, thiefKey);
    const payload = (over: object) => ({ ...structuredClone(request), paymentPayload: { ...structuredClone(request.paymentPayload), payload: { mode: NETWORK_MAINNET_BRIDGE, transaction, ...over } } }) as FacilitatorRequest;
    const attempts: Array<[string, unknown]> = [
      ["only the signature", { transaction }],
      ["the terms and the signature", payload({})],
      ["an authorization of someone else with the same terms", payload({ authorization: forged })],
      ["the hash from the public memo", payload({ authorization: { ...forged, hash: authorization.hash } })],
      ["changed fields", payload({ authorization: { ...authorization, fields: { ...authorization.fields, resource: "https://shop.test/" } } })],
    ];
    for (const [label, attempt] of attempts) {
      const result = await server().recoverReceipt(attempt as FacilitatorRequest);
      expect(result.recovered, label).toBe(false);
      const text = JSON.stringify(result);
      for (const secret of [RESOURCE, ORDER, authorization.hash, buyer.address]) expect(text, label).not.toContain(secret);
    }
    // It looks the same as for a payment that nobody settled.
    const known = await server().recoverReceipt(payload({ authorization: forged }));
    const unknown = await server({ store: new MemoryPaymentStore() }).recoverReceipt(payload({ authorization: forged }));
    expect(known).toEqual(unknown);
  });

  it("needs every term to be the same, on Edgenet", async () => {
    const request = await edgenetPayment();
    expect((await server().settle(request)).success).toBe(true);
    const { extra } = request.paymentRequirements;
    const changed: Array<[string, FacilitatorRequest]> = [
      ["amount", withTerms(request, { amount: "999" })],
      ["payTo", withTerms(request, { payTo: partner })],
      ["asset", withTerms(request, { asset: "lamports" })],
      ["scheme", withTerms(request, { scheme: "other" })],
      ["order", withTerms(request, { extra: { ...extra, orderDigest: "cd".repeat(32) } })],
      ["no order", withTerms(request, { extra: { ...extra, orderDigest: undefined } })],
      ["splits", withTerms(request, { scheme: SCHEME_EXACT_SPLIT, payTo: PAY_TO_SPLITS, amount: "1000000", extra: { ...extra, splits } })],
      ["resource", withResource(request, "https://shop.test/private-report?id=2")],
      ["no resource", { ...request, paymentPayload: { ...request.paymentPayload, resource: undefined } }],
    ];
    for (const [label, other] of changed) expect((await server().recoverReceipt(other)).recovered, label).toBe(false);
    expect(reasonOf(await server().recoverReceipt(withResource(request, "https://shop.test/")))).toBe("receipt_not_found");
    expect(reasonOf(await server().recoverReceipt(request))).toBe("recovered");
  });

  it("needs every term to be the same, on Mainnet, whether the receipt was saved or not", async () => {
    const request = await customMainnet({ splits, order: ORDER });
    const { extra } = request.paymentRequirements;
    const other = [{ ...splits[0]!, bps: 8_000, amount: "800000" }, { ...splits[1]!, bps: 2_000, amount: "200000" }];
    const changed: Array<[string, FacilitatorRequest]> = [
      ["amount", withTerms(request, { amount: "10", extra: { ...extra, splits: [{ ...splits[0]!, amount: "9" }, { ...splits[1]!, amount: "1" }] } })],
      ["payTo", withTerms(request, { scheme: "exact", payTo: partner, extra: { orderDigest: ORDER } })],
      ["asset", withTerms(request, { asset: "USDC" })],
      ["splits", withTerms(request, { extra: { ...extra, splits: other } })],
      ["no splits", withTerms(request, { scheme: "exact", payTo: seller, extra: { orderDigest: ORDER } })],
      ["order", withTerms(request, { extra: { ...extra, orderDigest: "cd".repeat(32) } })],
      ["no order", withTerms(request, { extra: { splits } })],
      ["resource", withResource(request, "https://shop.test/")],
    ];
    const check = async () => {
      for (const [label, item] of changed) expect((await server().recoverReceipt(item)).recovered, label).toBe(false);
    };
    // As if the facilitator had stopped right after the claim.
    await store.claim(`mainnet:${bridgeBody(request).transaction}`, 1_000);
    await check();
    store = makeStore.memory();
    const settled = await server().settle(request);
    expect(settled.success).toBe(true);
    await check();
    expect(receiptOf(await server().recoverReceipt(request))).toEqual(settled.receipt);
  });

  it("doesn't match a lower Mainnet price than the payer signed", async () => {
    const { request } = await mainnetPayment();
    const cheaper = withTerms(request, { amount: "1" });
    await store.claim(`mainnet:${bridgeBody(request).transaction}`, 1_000);
    expect(reasonOf(await server().recoverReceipt(cheaper))).toBe("receipt_not_found");
    store = makeStore.memory();
    await server().settle(request);
    expect(reasonOf(await server().recoverReceipt(cheaper))).toBe("receipt_not_found");
  });

  it("is told nothing useful about a payment that was never settled here", async () => {
    const { request } = await mainnetPayment();
    expect(await server().recoverReceipt(request)).toMatchObject({ recovered: false, errorReason: "receipt_not_found" });
    expect(await server().recoverReceipt(await edgenetPayment())).toMatchObject({ recovered: false, errorReason: "receipt_not_found" });
    // Asking didn't use it up.
    expect((await server().settle(request)).success).toBe(true);
  });

  it("refuses garbage without throwing", async () => {
    for (const body of [null, {}, [], "text", { x402Version: 2, paymentPayload: {}, paymentRequirements: {} }]) {
      expect(await server().recoverReceipt(body as unknown as FacilitatorRequest)).toMatchObject({ recovered: false, errorReason: "invalid_payload" });
    }
    expect(reasonOf(await server().recoverReceipt(withTerms(await edgenetPayment(), { network: "solana" })))).toBe("unsupported_network");
  });
});

describe("a facilitator that stopped halfway", () => {
  /** Broadcasts, and then never hears back: what a new process finds afterwards. */
  async function stopAfterSending(request: FacilitatorRequest, lands: boolean): Promise<void> {
    const dying = new Chain();
    let sent!: () => void;
    const reached = new Promise<void>((resolve) => (sent = resolve));
    dying.sendTransaction = async (wire) => {
      if (lands) await chain.sendTransaction(wire);
      sent();
      return new Promise<string>(() => undefined);
    };
    void server({ rpc: dying }).settle(request);
    await reached;
  }

  it("asks the chain, and signs the receipt again if the payment landed", async () => {
    const request = await edgenetPayment();
    const started = new Date(time).toISOString();
    await stopAfterSending(request, true);
    time += 60_000;
    const result = await server().recoverReceipt(request);
    expect(result).toMatchObject({ recovered: true, reissued: true });
    // Not the time of asking, so an old payment doesn't become a new one.
    expect(receiptOf(result).fields).toMatchObject({ resource: RESOURCE, order: ORDER, payTo: seller, amount: "1000", settledAt: started });
    expect(verifyDeliveryReceipt(receiptOf(result), keys.mldsa65.publicKey).valid).toBe(true);
    expect(await server().recoverReceipt(request)).toEqual({ ...result, reissued: false });
    expect((await server().settle(request)).errorReason).toBe("transaction_replayed");
    expect(chain.sent).toHaveLength(1);
  });

  it("keeps to the terms that it was sent for", async () => {
    const request = await edgenetPayment();
    await stopAfterSending(request, true);
    expect(reasonOf(await server().recoverReceipt(withResource(request, "https://shop.test/expensive")))).toBe("receipt_not_found");
  });

  it("says that the result is unknown if the chain can't tell, and never sends anything", async () => {
    const request = await edgenetPayment();
    await stopAfterSending(request, false);
    const unknown = async () => {
      const result = await server().recoverReceipt(request);
      expect(result).toMatchObject({ recovered: false, errorReason: "settlement_unknown" });
      expect(JSON.stringify(result)).not.toContain("api-key");
    };
    await unknown();
    chain.down = true;
    await unknown();
    chain.down = false;
    chain.status = { slot: 1, confirmations: 0, err: null, confirmationStatus: "processed" };
    await unknown();
    chain.status = { slot: 1, confirmations: 1, err: { InstructionError: [0, "x"] }, confirmationStatus: "confirmed" };
    expect(reasonOf(await server().recoverReceipt(request))).toBe("transaction_failed");
    expect(chain.sent).toHaveLength(0);
    // The claim still holds, so nobody else sends it either.
    chain.status = undefined;
    expect((await server().settle(request)).errorReason).toBe("transaction_replayed");
    expect(chain.sent).toHaveLength(0);
  });

  it("finds a payment that was confirmed too late for the first answer", async () => {
    const request = await edgenetPayment();
    chain.confirmError = new Error("Timed out waiting for confirmation");
    expect((await server().settle(request)).errorReason).toBe("settlement_failed");
    expect(await server().recoverReceipt(request)).toMatchObject({ recovered: true, reissued: true });
  });

  it("recovers a Mainnet payment that was claimed and not saved, also after its 24 hours", async () => {
    const { request } = await mainnetPayment({ bindTransaction: true });
    const { transaction } = bridgeBody(request);
    await store.claim(`mainnet:${transaction}`, 172_800);
    time += DAY + 3_600_000;
    mainnet.before = (method) => { if (method === "getTransaction") throw new Error("https://mainnet.test/?api-key=secret"); };
    const down = await server().recoverReceipt(request);
    expect(down).toMatchObject({ recovered: false, errorReason: "settlement_unknown" });
    expect(JSON.stringify(down)).not.toContain("api-key");
    mainnet.before = () => undefined;
    const result = await server().recoverReceipt(request);
    expect(result).toMatchObject({ recovered: true, reissued: true });
    const { fields } = receiptOf(result);
    expect(fields).toMatchObject({ transaction, payer: buyer.address, amount: "1000000", resource: RESOURCE });
    expect(fields.settledAt).toBe(new Date(mainnet.landed.get(transaction)!.tx.blockTime! * 1000).toISOString());
    expect(fields.messageSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await server().recoverReceipt(request)).toEqual({ ...result, reissued: false });
    expect(mainnet.calls.filter((method) => method === "sendTransaction")).toHaveLength(1);
  });

  it("leaves a Mainnet claim alone that something else made", async () => {
    store = makeStore.redis();
    const { request } = await mainnetPayment();
    redis.data.set(`pq402:payment:mainnet:${bridgeBody(request).transaction}`, { value: "pay:pl_1111111111111111", until: Infinity });
    expect((await server().settle(request)).errorReason).toBe("transaction_replayed");
    expect(reasonOf(await server().recoverReceipt(request))).toBe("receipt_not_found");
  });

  it("forgets terms whose payment certainly wasn't sent", async () => {
    const request = await edgenetPayment();
    chain.sendError = new RpcError("Transaction simulation failed: insufficient lamports", -32002);
    expect((await server().settle(request)).errorReason).toBe("settlement_failed");
    chain.sendError = null;
    expect(reasonOf(await server().recoverReceipt(request))).toBe("receipt_not_found");
    const other = withResource(request, "https://shop.test/other");
    expect((await server().settle(other)).success).toBe(true);
    expect(reasonOf(await server().recoverReceipt(request))).toBe("receipt_not_found");
    expect(receiptOf(await server().recoverReceipt(other)).fields.resource).toBe("https://shop.test/other");
  });

  it("doesn't put its own terms on a payment that another facilitator sent", async () => {
    const request = await edgenetPayment();
    // Both looked before either had sent it.
    chain.sendError = new RpcError("Transaction simulation failed: This transaction has already been processed", -32002);
    expect((await server().settle(request)).errorReason).toBe("transaction_replayed");
    chain.sendError = null;
    chain.status = { slot: 1, confirmations: 1, err: null, confirmationStatus: "confirmed" };
    expect(reasonOf(await server().recoverReceipt(request))).toBe("receipt_not_found");
  });
});

/** Fails before anything is sent, so the payment is given up and its transaction can still pay for something else. */
const PREFLIGHT = new RpcError("Transaction simulation failed: insufficient lamports", -32002);

describe.each(["memory", "redis"] as const)("one transaction and two sets of terms, with the %s store", (kind) => {
  beforeEach(() => { store = makeStore[kind](); });
  /** The transaction names no URL, so it can be offered for both. */
  const both = async () => {
    const request = await edgenetPayment();
    return { a: withResource(request, "https://shop.test/expensive"), b: withResource(request, "https://shop.test/cheap") };
  };
  const onlyB = async (a: FacilitatorRequest, settled: { receipt?: SignedDeliveryReceipt }, b: FacilitatorRequest) => {
    expect(reasonOf(await server().recoverReceipt(a))).toBe("receipt_not_found");
    expect(await server().recoverReceipt(b)).toMatchObject({ recovered: true, reissued: false, receipt: settled.receipt });
  };
  /** A recovery for A that has read A's record and waits for the chain, while A is given up. */
  async function recoveringA(a: FacilitatorRequest) {
    let recovering!: Promise<RecoverResult>, answer!: () => void, asked!: () => void;
    const gate = new Promise<void>((resolve) => (answer = resolve)), asking = new Promise<void>((resolve) => (asked = resolve));
    const slow = new Chain(), failing = new Chain();
    slow.getSignatureStatus = async (id) => { asked(); await gate; return chain.getSignatureStatus(id); };
    failing.sendTransaction = async () => { recovering = server({ rpc: slow }).recoverReceipt(a); await asking; throw PREFLIGHT; };
    expect((await server({ rpc: failing }).settle(a)).errorReason).toBe("settlement_failed");
    return { recovering, answer };
  }

  it("signs nothing for terms that were given up while the chain was asked", async () => {
    const { a, b } = await both();
    const { recovering, answer } = await recoveringA(a);
    const settled = await server().settle(b);
    expect(settled.success).toBe(true);
    answer();
    expect(reasonOf(await recovering)).toBe("receipt_not_found");
    await onlyB(a, settled, b);
  });

  it("nor while the other terms are still being settled", async () => {
    const { a, b } = await both();
    const { recovering, answer } = await recoveringA(a);
    chain.onConfirm = async () => { answer(); expect(reasonOf(await recovering)).toBe("receipt_not_found"); };
    const settled = await server().settle(b);
    expect(settled.receipt!.fields.resource).toBe("https://shop.test/cheap");
    await onlyB(a, settled, b);
  });

  it("nor from a record that couldn't be deleted, once something else has claimed the payment", async () => {
    const { a, b } = await both();
    const replace = store.replaceRecord.bind(store);
    store.replaceRecord = async (id, from, to, ttl) => { if (to === null) throw new Error("offline"); return replace(id, from, to, ttl); };
    chain.sendError = PREFLIGHT;
    expect((await server().settle(a)).errorReason).toBe("settlement_failed");
    chain.sendError = null;
    // A session deposit and version 0.9.2 claim without a holder, and keep no record.
    const plain: PaymentStore = { claim: (id, ttl) => store.claim(id, ttl), release: (id) => store.release(id) };
    const { transaction, success } = await server({ store: plain }).settle(b);
    expect(success).toBe(true);
    expect(await store.readRecord(transaction)).toContain('"terms"');
    expect(reasonOf(await server().recoverReceipt(a))).toBe("receipt_not_found");
    expect(reasonOf(await server().recoverReceipt(b))).toBe("receipt_not_found");
  });

  it("nor if that happens while the chain is asked", async () => {
    const { a, b } = await both();
    const replace = store.replaceRecord.bind(store);
    store.replaceRecord = async (id, from, to, ttl) => { if (to === null) throw new Error("offline"); return replace(id, from, to, ttl); };
    const { recovering, answer } = await recoveringA(a);
    expect((await server({ store: { claim: (id, ttl) => store.claim(id, ttl), release: (id) => store.release(id) } }).settle(b)).success).toBe(true);
    answer();
    expect(reasonOf(await recovering)).toBe("receipt_not_found");
  });

  it("nor from a record that was written after the payment was given up", async () => {
    const { a, b } = await both();
    const replace = store.replaceRecord.bind(store);
    let late!: () => Promise<boolean>;
    store.replaceRecord = async (id, from, to, ttl) => { if (to?.includes('"terms"')) late ??= () => replace(id, from, to, ttl); throw new Error("timed out"); };
    expect((await server().settle(a)).errorReason).toBe("payment_store_unavailable");
    store.replaceRecord = replace;
    expect(await late()).toBe(true);
    expect(reasonOf(await server().recoverReceipt(a))).toBe("receipt_not_found");
    const settled = await server().settle(b);
    expect(settled.success).toBe(true);
    await onlyB(a, settled, b);
  });

  it.each(["finished", "unfinished"])("doesn't let a settlement or a recovery replace or return another %s record", async (state) => {
    const { a, b } = await both();
    const sealed = { settledAt: "2026-01-01T00:00:00.000Z", signature: "x", known: {} };
    const foreign = JSON.stringify({ v: 1, terms: "ab".repeat(32), at: "2026-01-01T00:00:00.000Z", holder: "settle:other", ...(state === "finished" && { sealed }) });
    chain.onConfirm = async () => {
      const id = [...chain.landed][0]!;
      expect(await store.replaceRecord(id, await store.readRecord(id), foreign, 60)).toBe(true);
    };
    const settled = await server().settle(b);
    expect(settled.receipt!.fields.resource).toBe("https://shop.test/cheap");
    expect(await store.readRecord(settled.transaction)).toBe(foreign);
    expect(reasonOf(await server().recoverReceipt(a))).toBe("receipt_not_found");
    // The same while a recovery asks the chain, although its claim still stands.
    const holder = (await store.claimHolder(settled.transaction))!;
    expect(holder).toMatch(/^settle:[0-9a-f]{32}$/);
    const slow = new Chain();
    slow.getSignatureStatus = async (id) => {
      const mine = await store.readRecord(id);
      if (mine !== foreign) await store.replaceRecord(id, mine, foreign, 60);
      return chain.getSignatureStatus(id);
    };
    const c = withResource(b, "https://shop.test/third");
    await store.release(settled.transaction);
    await store.replaceRecord(settled.transaction, foreign, null, 1);
    chain.onConfirm = null;
    chain.landed.clear();
    chain.confirmError = new Error("Timed out waiting for confirmation");
    expect((await server().settle(c)).errorReason).toBe("settlement_failed");
    expect(await store.claimHolder(settled.transaction)).not.toBe(holder);
    expect(reasonOf(await server({ rpc: slow }).recoverReceipt(c))).toBe("receipt_not_found");
    expect(await store.readRecord(settled.transaction)).toBe(foreign);
  });

  it("checks a Mainnet claim before and after asking the chain", async () => {
    const { request } = await mainnetPayment();
    const id = `mainnet:${bridgeBody(request).transaction}`;
    const asked = mainnet.calls.length;
    expect(reasonOf(await server().recoverReceipt(request))).toBe("receipt_not_found");
    expect(mainnet.calls).toHaveLength(asked);
    await store.claim(id, 172_800);
    let release: Promise<void> | undefined;
    mainnet.before = (method) => { if (method === "getTransaction") release ??= store.release(id); };
    expect(reasonOf(await server().recoverReceipt(request))).toBe("receipt_not_found");
    expect(await store.readRecord(id)).toBeNull();
  });

  it("doesn't put new terms over a receipt that is already there", async () => {
    const { a, b } = await both();
    const settled = await server().settle(b);
    // The claim is gone, and the chain no longer remembers the transaction either.
    await store.release(settled.transaction);
    chain.status = null;
    expect((await server().settle(a)).errorReason).toBe("transaction_replayed");
    expect(chain.sent).toHaveLength(1);
    expect((await server().recoverReceipt(b)).recovered).toBe(true);
  });

  it.each([
    ["HTTP 503", new RpcError("RPC sendTransaction failed (503)", 503)],
    ["a node that is behind", new RpcError("Node is behind by 200 slots", -32005)],
    ["a timeout", new DOMException("The operation timed out", "TimeoutError")],
    ["an expired blockhash", new RpcError("Transaction simulation failed: Blockhash not found", -32002)],
  ])("signs nothing for a payment that landed before its claim, when sending it again ends with %s", async (_name, error) => {
    const { a, b } = await both();
    expect((await server().settle(b)).success).toBe(true);
    time += DAY + 1_000;
    // The claim has expired. This node has forgotten the transaction, and another one still knows it.
    const forgetful = new Chain();
    forgetful.status = null;
    forgetful.sendError = error;
    expect((await server({ rpc: forgetful }).settle(a)).errorReason).toBe("settlement_failed");
    expect(reasonOf(await server().recoverReceipt(a))).toBe("receipt_not_found");
  });

  it("compares the time of the block, and waits if nobody knows it", async () => {
    const { a } = await both();
    chain.confirmError = new Error("Timed out waiting for confirmation");
    await server().settle(a);
    const at = Math.floor(time / 1000);
    const asked: unknown[] = [];
    const call = chain.call.bind(chain);
    chain.call = async <T>(method: string, params?: unknown[]) => { asked.push([method, params]); return call<T>(method); };
    chain.blockTime = () => null;
    expect(reasonOf(await server().recoverReceipt(a))).toBe("settlement_unknown");
    chain.blockTime = () => { throw new Error("offline"); };
    expect(reasonOf(await server().recoverReceipt(a))).toBe("settlement_unknown");
    chain.blockTime = () => at - 3_605;
    expect(reasonOf(await server().recoverReceipt(a))).toBe("receipt_not_found");
    // The clocks may differ by up to an hour.
    chain.blockTime = () => at - 3_500;
    expect(await server().recoverReceipt(a)).toMatchObject({ recovered: true, reissued: true });
    expect(asked[0]).toEqual(["getBlockTime", [1]]);
  });

  it("signs nothing if it can't save the receipt", async () => {
    const { a } = await both();
    chain.confirmError = new Error("Timed out waiting for confirmation");
    await server().settle(a);
    const replace = store.replaceRecord.bind(store);
    store.replaceRecord = async () => { throw new Error("offline"); };
    expect(reasonOf(await server().recoverReceipt(a))).toBe("payment_store_unavailable");
    store.replaceRecord = replace;
    expect((await server().recoverReceipt(a)).recovered).toBe(true);
  });

  it("finds a Mainnet claim only with the terms it was made for, whoever asks first", async () => {
    const { request } = await mainnetPayment();
    const cheaper = withTerms(request, { amount: "10" }), odd = withTerms(request, { scheme: "whatever" });
    const replace = store.replaceRecord.bind(store), claim = store.claim.bind(store);
    const early: string[] = [];
    // The price was lower than what the payer signed, and the record is lost.
    store.claim = async (...args) => { const done = await claim(...args); if (done) early.push(reasonOf(await server().recoverReceipt(request))); return done; };
    store.replaceRecord = async () => { throw new Error("offline"); };
    expect((await server().settle(cheaper)).success).toBe(true);
    store.replaceRecord = replace;
    expect(early).toEqual(["receipt_not_found"]);
    expect(reasonOf(await server().recoverReceipt(request))).toBe("receipt_not_found");
    expect(await server().recoverReceipt(cheaper)).toMatchObject({ recovered: true, reissued: true });
    // A claim of version 0.9.2 names no terms. A made-up scheme is refused, so it can't take the place of the real request.
    redis.data.clear();
    store = makeStore[kind]();
    await store.claim(`mainnet:${bridgeBody(request).transaction}`, 172_800);
    expect(reasonOf(await server().recoverReceipt(cheaper))).toBe("receipt_not_found");
    expect(reasonOf(await server().recoverReceipt(odd))).toBe("invalid_payload");
    expect((await server().recoverReceipt(request)).recovered).toBe(true);
  });
});

describe("the store", () => {
  beforeEach(() => { store = makeStore.redis(); });
  const sealed = (command: string[]) => command[0] === "EVAL" && command[5]!.includes("sealed");
  const isRecord = (command: string[]) => command[0] === "EVAL" || command[1]?.includes("record:") === true;

  it("can lose the record of a settled payment without losing the settlement", async () => {
    for (const request of [await edgenetPayment(), (await mainnetPayment()).request]) {
      redis.fail = sealed;
      const settled = await server().settle(request);
      expect(settled).toMatchObject({ success: true });
      expect(verifyDeliveryReceipt(settled.receipt!, keys.mldsa65.publicKey).valid).toBe(true);
      redis.fail = () => false;
      // The chain still knows, and the answer says that it isn't the first receipt.
      expect(await server().recoverReceipt(request)).toMatchObject({ recovered: true, reissued: true });
    }
  });

  it("can hang after the money has moved, and the settlement is still answered", async () => {
    redis.hang = sealed;
    const started = performance.now();
    expect((await server().settle(await edgenetPayment())).success).toBe(true);
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it("can hang before anything is sent, and the payment is still answered", async () => {
    redis.hang = (command) => isRecord(command) || command[0] === "DEL";
    expect((await server().settle(await edgenetPayment())).errorReason).toBe("payment_store_unavailable");
    expect(chain.sent).toHaveLength(0);
  }, 20_000);

  it("can fail to release a payment that wasn't sent, which then stays used", async () => {
    const request = await edgenetPayment();
    redis.fail = (command) => isRecord(command) || command[0] === "DEL";
    expect((await server().settle(request)).errorReason).toBe("payment_store_unavailable");
    redis.fail = () => false;
    expect((await server().settle(request)).errorReason).toBe("transaction_replayed");
    expect(chain.sent).toHaveLength(0);
  });

  it("doesn't return a receipt that another key signed, such as one from before a key change", async () => {
    for (const request of [await edgenetPayment(), (await mainnetPayment()).request]) {
      expect((await server().settle(request)).success).toBe(true);
      const newKey = createFacilitator({ keys: { ...keys, mldsa65: deriveMlDsa65Keypair(fill(51)) }, rpc: chain, store, mainnetRpc: mainnet.rpc(), payTo: seller, autoAirdrop: false, now: () => new Date(time) });
      const refused = await newKey.recoverReceipt(request);
      expect(refused).toMatchObject({ recovered: false, errorReason: "receipt_unreadable", errorMessage: expect.stringContaining("receipt key") });
      expect((await server().recoverReceipt(request)).recovered).toBe(true);
    }
  });

  it("stops a payment before anything is sent if it can't write", async () => {
    const request = await edgenetPayment();
    redis.fail = () => true;
    expect((await server().settle(request)).errorReason).toBe("payment_store_unavailable");
    redis.fail = isRecord;
    expect((await server().settle(request)).errorReason).toBe("payment_store_unavailable");
    expect(chain.sent).toHaveLength(0);
    redis.fail = () => false;
    expect((await server().settle(request)).success).toBe(true);
  });

  it("answers a recovery with its own trouble, not with a wrong result", async () => {
    const { request } = await mainnetPayment();
    const edgenet = await edgenetPayment();
    await server().settle(request);
    await server().settle(edgenet);
    redis.fail = () => true;
    expect(reasonOf(await server().recoverReceipt(request))).toBe("payment_store_unavailable");
    expect(reasonOf(await server().recoverReceipt(edgenet))).toBe("payment_store_unavailable");
  });

  it("never holds the URL, the order, the recipient or the authorization, and lasts as long as the claim", async () => {
    const bridge = await customMainnet({ splits, order: ORDER });
    await server().settle(await edgenetPayment());
    await server().settle(bridge);
    const stored = [...redis.data].map(([key, { value }]) => `${key} ${value}`).join("\n");
    expect([...redis.data.keys()].filter((key) => key.startsWith("pq402:payment:record:"))).toHaveLength(2);
    for (const secret of ["shop.test", ORDER, seller, partner, bridgeBody(bridge).authorization.hash, base58Encode(agent.address)]) expect(stored).not.toContain(secret);
    const lifetimes = redis.commands.filter(([name]) => name === "EVAL").map((command) => Number(command[6]));
    expect(lifetimes).toEqual([86_400, 86_400, 172_800]);
  });

  it("doesn't trust a record that was changed", async () => {
    const { request } = await mainnetPayment();
    await server().settle(request);
    const key = `pq402:payment:record:mainnet:${bridgeBody(request).transaction}`;
    const entry = redis.data.get(key)!;
    redis.data.set(key, { ...entry, value: entry.value.replace('"amount":"1000000"', '"amount":"9000000"') });
    expect(reasonOf(await server().recoverReceipt(request))).toBe("receipt_unreadable");
  });

  it("doesn't let whoever reads it test guesses of a Mainnet URL", async () => {
    const { request } = await mainnetPayment();
    const settled = await server().settle(request);
    const { transaction, authorization } = bridgeBody(request);
    const { fields } = settled.receipt!;
    const key = `pq402:payment:record:mainnet:${transaction}`;
    const record = JSON.parse(redis.get(key)!) as SettlementRecord;
    const terms = { network: NETWORK_MAINNET_BRIDGE, transaction, scheme: "exact", payTo: seller, amount: "1000000", asset: "SOL", resource: RESOURCE, authorizationHash: authorization.hash };
    // Even the right guess doesn't match what is stored, unless the nonce is known, which only the authorization has.
    const { nonce } = authorization.fields;
    const stored = redis.get(`pq402:payment:mainnet:${transaction}`);
    expect(stored).toMatch(new RegExp(`^terms:${hashTerms({ ...terms, nonce })}:[0-9a-f]{32}$`));
    expect(stored).not.toContain(hashTerms(terms));
    const publicKey = bytesToBase64(keys.mldsa65.publicKey);
    expect(openRecord(record, fields, publicKey, nonce)).toEqual(settled.receipt);
    expect(openRecord(record, fields, publicKey)).toBeNull();
    expect([...redis.data.values()].join()).not.toContain(nonce);
    // A request without the nonce has no valid signature either.
    const without = structuredClone(request);
    delete (bridgeBody(without).authorization.fields as { nonce?: string }).nonce;
    expect(reasonOf(await server().recoverReceipt(without))).toBe("invalid_signature");
  });

  it("may be one that ignores the holder of a claim, and then only saved receipts come back", async () => {
    const inner = store;
    store = {
      claim: (id, ttl) => inner.claim(id, ttl), release: (id) => inner.release(id), claimHolder: (id) => inner.claimHolder(id),
      readRecord: (id) => inner.readRecord(id), replaceRecord: (id, from, to, ttl) => inner.replaceRecord(id, from, to, ttl),
    };
    const [first, second] = [await edgenetPayment(), await edgenetPayment({ amount: "2000" })];
    expect((await server().settle(first)).success).toBe(true);
    expect((await server().recoverReceipt(first)).recovered).toBe(true);
    chain.confirmError = new Error("Timed out waiting for confirmation");
    await server().settle(second);
    expect(reasonOf(await server().recoverReceipt(second))).toBe("receipt_not_found");
  });

  it("may be one that only claims and releases, and then payments work as before", async () => {
    const claims = new Set<string>();
    const simple: PaymentStore = { claim: async (id) => !claims.has(id) && Boolean(claims.add(id)), release: async (id) => void claims.delete(id) };
    for (const request of [await edgenetPayment(), (await mainnetPayment()).request]) {
      const facilitator = server({ store: simple });
      expect((await facilitator.settle(request)).success).toBe(true);
      expect((await facilitator.settle(request)).errorReason).toBe("transaction_replayed");
      expect(await facilitator.recoverReceipt(request)).toMatchObject({ recovered: false, errorReason: "recovery_unavailable" });
      expect((await facilitator.getStatus()).receiptRecovery).toBe(false);
    }
    expect((await server().getStatus()).receiptRecovery).toBe(true);
  });

  it("in memory, drops the oldest records past its limit, and keeps every claim", async () => {
    const small = new MemoryPaymentStore({ maxRecords: 2 });
    for (const id of ["a", "b", "c"]) {
      expect(await small.claim(id, 60)).toBe(true);
      expect(await small.replaceRecord(id, null, `record ${id}`, 60)).toBe(true);
    }
    expect(await Promise.all(["a", "b", "c"].map((id) => small.readRecord(id)))).toEqual([null, "record b", "record c"]);
    expect(await small.claim("a", 60)).toBe(false);
    expect([await small.replaceRecord("b", null, "x", 60), await small.replaceRecord("b", "record b", null, 60), await small.readRecord("b")]).toEqual([false, true, null]);
  });
});

describe("a claim whose answer is lost", () => {
  const isClaim = ([name]: string[]) => name === "SET";
  const isRead = ([name, key]: string[]) => name === "GET" && !key!.includes("record:");
  /** True for the first command that matches, or the first `times`. */
  const first = (matches: (command: string[]) => boolean, times = 1) => (command: string[]) => matches(command) && times-- > 0;
  const buy = (shop: ReturnType<typeof shopWith>) =>
    bridgeFetch(RESOURCE, undefined, { wallet: buyer, authorizationKey, rpc: mainnet.rpc(), maxLamports: 1_000_000n, api: API, fetch: shop.fetch });
  const claimKey = (request: FacilitatorRequest) => `pq402:payment:mainnet:${bridgeBody(request).transaction}`;
  const termsIn = (request: FacilitatorRequest) => redis.get(claimKey(request))!.split(":").slice(0, 2).join(":");
  beforeEach(() => { store = makeStore.redis(); });

  it.each(["lost after the write", "lost before the write", "about a repeat"])("doesn't cost a Mainnet buyer the purchase, if it is %s", async (when) => {
    const shop = shopWith(server());
    redis[when === "about a repeat" ? "repeat" : when.includes("after") ? "lose" : "fail"] = first(isClaim);
    const { response, payment } = await buy(shop);
    expect([response.status, await response.json(), shop.served()]).toEqual([200, { secret: "report" }, 1]);
    expect(mainnet.landed.size).toBe(1);
    const request = structuredClone({ x402Version: 2, paymentPayload: payment!.payload, paymentRequirements: payment!.terms }) as FacilitatorRequest;
    expect((await server().settle(request)).errorReason).toBe("transaction_replayed");
    expect(reasonOf(await server().recoverReceipt(request))).toBe("recovered");
    expect(shop.served()).toBe(1);
  });

  it.each(["edgenet", "mainnet"] as const)("still settles one of many parallel requests on two servers, on %s", async (network) => {
    for (const lost of [first(isClaim), first(isClaim, 3), isClaim]) {
      redis.lose = lost;
      const request = network === "edgenet" ? await edgenetPayment({ amount: String(1_000 + redis.data.size) }) : (await mainnetPayment()).request;
      const sentBefore = chain.sent.length;
      const results = await Promise.all(Array.from({ length: 8 }, (_, i) => (i % 2 ? one : two)().settle(request)));
      expect(results.filter(({ success }) => success)).toHaveLength(1);
      for (const { success, errorReason } of results) if (!success) expect(["transaction_replayed", "payment_store_unavailable"]).toContain(errorReason);
      expect(chain.sent.length - sentBefore).toBe(network === "edgenet" ? 1 : 0);
      redis.lose = () => false;
      expect((await server().settle(request)).errorReason).toBe("transaction_replayed");
    }
  });
  const one = () => server();
  const two = () => server({ store: makeStore.redis() });

  it("belongs to nobody else: an attempt that finds another claim with the same terms delivers nothing", async () => {
    const { request } = await mainnetPayment();
    expect((await server().settle(request)).success).toBe(true);
    redis.lose = isClaim;
    expect((await two().settle(request)).errorReason).toBe("transaction_replayed");
    redis.lose = () => false;
    // Nor a claim of 0.10.0, which has the terms and no more.
    const old = (await mainnetPayment()).request;
    await server().settle(old);
    redis.data.set(claimKey(old), { value: termsIn(old), until: time + DAY });
    redis.lose = isClaim;
    expect((await server().settle(old)).errorReason).toBe("transaction_replayed");
  });

  it("isn't taken for made if the store can't be read either, or never made it", async () => {
    const { request } = await mainnetPayment();
    redis.fail = isClaim;
    expect((await server().settle(request)).errorReason).toBe("payment_store_unavailable");
    redis.fail = isRead;
    redis.lose = isClaim;
    expect((await server().settle(request)).errorReason).toBe("payment_store_unavailable");
    [redis.fail, redis.lose] = [() => false, () => false];
    expect((await server().settle(request)).errorReason).toBe("transaction_replayed");
    // The money has moved, and the buyer still gets a receipt to show.
    expect(await server().recoverReceipt(request)).toMatchObject({ recovered: true, reissued: true });
  });

  it("finds old and new claims without a saved receipt, only for their own terms", async () => {
    const { request } = await mainnetPayment();
    await server().settle(request);
    const terms = termsIn(request);
    const other = `terms:${"0".repeat(64)}`;
    const holders: Array<[string, string]> = [[terms, "recovered"], [`${terms}:${"ab".repeat(16)}`, "recovered"], ["1", "recovered"], [other, "receipt_not_found"], [`${other}:${"ab".repeat(16)}`, "receipt_not_found"], ["terms:", "receipt_not_found"]];
    for (const [value, expected] of holders) {
      redis.data.clear();
      redis.data.set(claimKey(request), { value, until: time + DAY });
      expect((await server().settle(request)).errorReason, value).toBe("transaction_replayed");
      expect(reasonOf(await server().recoverReceipt(request)), value).toBe(expected);
    }
  });
});

describe("recoverReceipt in the client", () => {
  it("gets the receipt of a Mainnet payment whose answer was lost, and pays nothing", async () => {
    const facilitator = server();
    const shop = shopWith(facilitator, () => true);
    const lost = (await bridgeFetch(RESOURCE, undefined, { wallet: buyer, authorizationKey, rpc: mainnet.rpc(), maxLamports: 1_000_000n, api: API, fetch: shop.fetch }).catch((error: unknown) => error)) as BridgePaymentError;
    expect(lost.paid).toBe("yes");
    const balance = mainnet.sol.get(buyer.address);
    const { receipt, reissued, reason } = await recoverReceipt(lost.payment, { api: API, fetch: shop.fetch });
    expect([reissued, reason, receipt!.fields.transaction]).toEqual([false, null, lost.payment.transaction]);
    expect(mainnet.sol.get(buyer.address)).toBe(balance);
    expect(shop.served()).toBe(1);
    // The seller's paywall still sells one answer for one payment.
    expect((await sendPayment(lost.payment, { fetch: async (input, init) => createPaywall({ networks: [NETWORK_MAINNET_BRIDGE], payTo: seller, priceLamports: 1_000_000n, facilitator })(new Request(input, init), () => Response.json({ secret: 2 })) })).response.status).toBe(402);
  });

  it("gets the receipt of an Edgenet payment", async () => {
    const shop = shopWith(server(), () => true);
    const url = "https://shop.test/edgenet";
    const payment = await preparePayment(url, await shop.fetch(url), { signer: agent, api: API, fetch: shop.fetch });
    await expect(sendPayment(payment, { fetch: shop.fetch })).rejects.toThrow("socket hang up");
    expect((await recoverReceipt(payment, { api: `${API}/`, fetch: shop.fetch })).receipt!.fields).toMatchObject({ transaction: payment.transaction, resource: url });
  });

  it("sends neither the order's text nor a signed transaction that could still land", async () => {
    const { payment } = await mainnetPayment();
    const withMore = structuredClone({ ...payment, terms: { ...payment.terms, extra: { ...payment.terms.extra, order: { secret: "gift" } } } }) as PreparedPayment;
    (withMore.payload.payload as { signedTransaction?: string }).signedTransaction = bytesToBase64(payment.signedTransaction);
    const shop = shopWith(server());
    expect(await recoverReceipt(withMore, { api: API, fetch: shop.fetch })).toEqual({ receipt: null, reissued: false, reason: "receipt_not_found" });
    const text = JSON.stringify(shop.sent.at(-1)!.body);
    expect(text).not.toContain("signedTransaction");
    expect(text).not.toContain("gift");
  });

  it("accepts only a receipt for this payment, from the facilitator that it trusted", async () => {
    const { payment, request } = await mainnetPayment();
    const { receipt } = await server().settle(request);
    const answer = (body: unknown, status = 200) => ({ api: API, fetch: (async () => Response.json(body, { status })) as typeof fetch });
    const stranger = await createFacilitator({ keys: { ...keys, mldsa65: deriveMlDsa65Keypair(fill(50)) }, rpc: chain, store: new MemoryPaymentStore(), mainnetRpc: mainnet.rpc(), autoAirdrop: false }).settle(request);
    expect(await recoverReceipt(payment, answer({ recovered: true, receipt: stranger.receipt }))).toMatchObject({ receipt: null, reason: "the receipt is facilitator_key_mismatch" });
    const { receipt: other } = await server().settle(await customMainnet({}));
    expect(await recoverReceipt(payment, answer({ recovered: true, receipt: other }))).toMatchObject({ receipt: null, reason: "the receipt is for another transaction" });
    expect((await recoverReceipt(payment, answer({ recovered: true, receipt }))).receipt).toEqual(receipt);
  });

  it("gives a reason for a malformed receipt instead of throwing", async () => {
    const { payment } = await mainnetPayment();
    for (const receipt of [{}, "x", 1, [], { fields: null }, { fields: {}, signature: 1, publicKey: 2, hash: 3 }]) {
      const answer = await recoverReceipt(payment, { api: API, fetch: async () => Response.json({ recovered: true, receipt }) });
      expect([answer.receipt, answer.reason?.startsWith("the receipt is ")]).toEqual([null, true]);
    }
  });

  it("explains an answer without a receipt, and an older facilitator", async () => {
    const { payment } = await mainnetPayment();
    const ask = (body: unknown, status: number) => recoverReceipt(payment, { api: API, fetch: async () => Response.json(body, { status }) });
    expect((await ask({ recovered: false, errorReason: "settlement_unknown" }, 503)).reason).toBe("settlement_unknown");
    expect((await ask({ error: "NOT_FOUND" }, 404)).reason).toBe("recovery_unavailable");
    expect((await ask(null, 500)).reason).toBe("HTTP 500");
    await expect(recoverReceipt(payment, { api: API, fetch: async () => new Response("<html>", { status: 502 }) })).rejects.toThrow("HTTP 502");
    await expect(recoverReceipt(payment, { api: "http://facilitator.test/api/v1" })).rejects.toThrow("https");
  });
});
