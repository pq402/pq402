import { ed25519 } from "@noble/curves/ed25519.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentFromKeypair,
  base58Encode,
  BRIDGE_NOTICE,
  bridgeFetch,
  BridgePaymentError,
  broadcastBridgePayment,
  createFacilitator,
  createPaywall,
  createPq402Client,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  findTypedSignerAddress,
  mainnetWalletFromSecretKey,
  MainnetRpc,
  MemoryPaymentStore,
  NETWORK_LOCAL_SIM,
  NETWORK_EDGENET_PQ,
  NETWORK_MAINNET_BRIDGE,
  PaymentLimitError,
  prepareBridgePayment,
  sendPayment,
  signBridgeAuthorization,
  USDC_MINT,
  usdcAccount,
  verifyDeliveryReceipt,
  type BridgePaymentOptions,
  type Facilitator,
  type FacilitatorRequest,
  type PaymentStore,
  type PaywallOptions,
  type PreparedBridgePayment,
} from "../src/index.js";
import { buildBridgeTransaction, parseLegacyTransaction, type MainnetTransaction } from "../src/bridge/mainnet.js";
import { FakeRpc } from "./fake-rpc.js";
import { FakeMainnet } from "./fake-mainnet.js";
import { stuckBodies } from "./stuck-body.js";

const fill = (n: number) => new Uint8Array(32).fill(n);
const facilitatorKeypair = deriveMlDsa44Keypair(fill(1));
const keys = {
  mldsa44: { ...agentFromKeypair(facilitatorKeypair), keypair: facilitatorKeypair },
  mldsa65: deriveMlDsa65Keypair(fill(2)),
  ephemeral: false,
};
const buyer = mainnetWalletFromSecretKey(fill(21));
const seller = mainnetWalletFromSecretKey(fill(22)).address;
const thief = mainnetWalletFromSecretKey(fill(23));
const authorizationKey = deriveMlDsa65Keypair(fill(24));
const URL_A = "https://shop.test/report?id=1";
const API = "https://facilitator.test/api/v1";
const SOL_PRICE = 1_000_000n;
const USDC_PRICE = 250_000n;

let chain: FakeMainnet;
let store: PaymentStore;
let facilitator: Facilitator;
let clock: () => Date;

beforeEach(() => {
  chain = new FakeMainnet();
  chain.sol.set(buyer.address, 1_000_000_000n);
  chain.sol.set(thief.address, 1_000_000_000n);
  chain.usdc.set(buyer.address, 5_000_000n);
  chain.usdc.set(seller, 0n);
  store = new MemoryPaymentStore();
  clock = () => new Date();
  facilitator = makeFacilitator();
});

function makeFacilitator(): Facilitator {
  return createFacilitator({ keys, rpc: new FakeRpc(), store, mainnetRpc: chain.rpc(), payTo: seller, autoAirdrop: false, now: () => clock() });
}

/** A shop, and the facilitator's status page, behind one `fetch`. */
function world(options: Partial<PaywallOptions> = {}) {
  const served = vi.fn(() => Response.json({ secret: "report" }));
  const paywall = createPaywall({
    networks: [NETWORK_MAINNET_BRIDGE],
    payTo: seller,
    priceLamports: SOL_PRICE,
    priceUsdc: USDC_PRICE,
    facilitator,
    ...options,
  });
  const fetchImpl = (async (input, init) => {
    const url = String(input);
    if (url === `${API}/status`) return Response.json(await facilitator.getStatus());
    return paywall(new Request(url, init), served);
  }) as typeof fetch;
  return { served, fetch: fetchImpl };
}

function pay(shop: { fetch: typeof fetch }, options: Partial<BridgePaymentOptions> = {}, url = URL_A) {
  return bridgeFetch(url, undefined, {
    wallet: buyer,
    authorizationKey,
    rpc: chain.rpc(),
    maxLamports: SOL_PRICE,
    api: API,
    fetch: shop.fetch,
    ...options,
  });
}

/** Paid and finalized, but not yet shown to the shop. */
async function paidButUnused(shop: { fetch: typeof fetch }, options: Partial<BridgePaymentOptions> = {}): Promise<PreparedBridgePayment> {
  const payment = await prepareBridgePayment(URL_A, await shop.fetch(URL_A), {
    wallet: buyer,
    authorizationKey,
    rpc: chain.rpc(),
    maxLamports: SOL_PRICE,
    api: API,
    fetch: shop.fetch,
    ...options,
  });
  await broadcastBridgePayment(payment, chain.rpc());
  return payment;
}

const request = (payment: PreparedBridgePayment): FacilitatorRequest =>
  structuredClone({ x402Version: 2, paymentPayload: payment.payload, paymentRequirements: payment.terms }) as FacilitatorRequest;
const bridgeBody = (item: FacilitatorRequest) =>
  item.paymentPayload.payload as { transaction?: string; authorization: PreparedBridgePayment["payload"]["payload"] extends infer P ? (P extends { authorization: infer A } ? A : never) : never };
const landed = (payment: PreparedBridgePayment): MainnetTransaction => chain.landed.get(payment.transaction)!.tx;

describe("a Bridge Mode payment", () => {
  it.each([
    ["SOL", { maxLamports: SOL_PRICE }, SOL_PRICE],
    ["USDC", { maxLamports: undefined, maxUsdc: USDC_PRICE }, USDC_PRICE],
  ] as const)("pays in %s and returns a receipt for this authorization, URL and transaction", async (asset, limits, price) => {
    const shop = world();
    const result = await pay(shop, limits);
    expect(result.receiptProblem).toBeNull();
    expect(await result.response.json()).toEqual({ secret: "report" });
    expect(shop.served).toHaveBeenCalledTimes(1);
    expect((asset === "SOL" ? chain.sol : chain.usdc).get(seller)).toBe(price);
    const receipt = result.receipt!;
    expect(verifyDeliveryReceipt(receipt, keys.mldsa65.publicKey).valid).toBe(true);
    const payload = result.payment!.payload.payload;
    expect(receipt.fields).toMatchObject({
      network: NETWORK_MAINNET_BRIDGE,
      transaction: result.payment!.transaction,
      payer: buyer.address,
      payTo: seller,
      amount: String(price),
      asset,
      resource: URL_A,
      authorizationHash: "authorization" in payload && payload.authorization.hash,
    });
  });

  it("says in the terms and in /supported that the transfer uses Ed25519", async () => {
    const body = (await (await world().fetch(URL_A)).json()) as { accepts: Array<{ extra: { notice: string; transferScheme: string } }> };
    expect(body.accepts).toHaveLength(2);
    for (const { extra } of body.accepts) expect(extra).toMatchObject({ notice: BRIDGE_NOTICE, transferScheme: "ed25519" });
    expect(BRIDGE_NOTICE).toBe(
      "Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.",
    );
    expect(facilitator.getSupported().kinds[1]).toMatchObject({ network: NETWORK_MAINNET_BRIDGE, extra: { notice: BRIDGE_NOTICE } });
  });

  it("signs with a key that Ed25519 verifies, over the whole message", async () => {
    const payment = await paidButUnused(world());
    const { signature, messageBytes } = parseLegacyTransaction(payment.signedTransaction);
    expect(ed25519.verify(signature, messageBytes, ed25519.getPublicKey(fill(21)))).toBe(true);
  });

  it("does nothing when the server asks for no payment", async () => {
    const result = await pay({ fetch: (async () => new Response("free")) as typeof fetch });
    expect(result.payment).toBeNull();
    expect(chain.calls).toEqual([]);
  });
});

describe("one Mainnet transaction unlocks one request", () => {
  it("refuses the same proof again, on this server and on another one that shares the store", async () => {
    const shop = world();
    const payment = await paidButUnused(shop);
    expect((await sendPayment(payment, { fetch: shop.fetch })).response.status).toBe(200);
    expect((await sendPayment(payment, { fetch: shop.fetch })).response.status).toBe(402);
    expect((await makeFacilitator().settle(request(payment))).errorReason).toBe("transaction_replayed");
    expect(shop.served).toHaveBeenCalledTimes(1);
  });

  it("lets one of many simultaneous claims through", async () => {
    const payment = await paidButUnused(world());
    const other = makeFacilitator();
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => (i % 2 ? facilitator : other).settle(request(payment))));
    expect(results.filter((item) => item.success)).toHaveLength(1);
    expect(results.filter((item) => item.errorReason === "transaction_replayed")).toHaveLength(7);
  });

  it("refuses other spellings of the signature", async () => {
    const payment = await paidButUnused(world());
    for (const spelling of [`1${payment.transaction}`, `${payment.transaction} `, "", 5]) {
      const copy = request(payment);
      bridgeBody(copy).transaction = spelling as string;
      expect((await facilitator.verify(copy)).invalidReason, String(spelling)).toBe("invalid_payload");
    }
  });

  it("keeps the record of a used transaction longer than the transaction can be claimed", async () => {
    const claim = vi.spyOn(store, "claim");
    const payment = await paidButUnused(world());
    await facilitator.settle(request(payment));
    expect(claim).toHaveBeenCalledWith(`mainnet:${payment.transaction}`, 172_800, expect.stringMatching(/^terms:[0-9a-f]{64}:[0-9a-f]{32}$/));
    clock = () => new Date(Date.now() + 86_410_000);
    store = new MemoryPaymentStore();
    facilitator = makeFacilitator();
    expect((await facilitator.settle(request(payment))).errorReason).toBe("transaction_too_old");
  });

  it("can still be claimed hours after it was paid", async () => {
    const payment = await paidButUnused(world());
    const later = Date.now() + 80_000_000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    clock = () => new Date(later);
    expect((await facilitator.settle(request(payment))).success).toBe(true);
    vi.restoreAllMocks();
  });

  it("settles nothing when the store is down, and doesn't use the payment up", async () => {
    const payment = await paidButUnused(world());
    const claim = vi.spyOn(store, "claim").mockRejectedValue(new Error("down"));
    expect((await facilitator.settle(request(payment))).errorReason).toBe("payment_store_unavailable");
    claim.mockRestore();
    expect((await facilitator.settle(request(payment))).success).toBe(true);
  });
});

describe("somebody else's transfer is worthless", () => {
  it("refuses a stranger who authorizes and presents a transaction seen on-chain", async () => {
    const payment = await paidButUnused(world());
    const copy = request(payment);
    const fields = bridgeBody(copy).authorization.fields;
    bridgeBody(copy).authorization = signBridgeAuthorization(fields, deriveMlDsa65Keypair(fill(66)));
    expect((await facilitator.settle(copy)).errorReason).toBe("authorization_not_in_transaction");
    // The attempt didn't use up the buyer's payment.
    expect((await facilitator.settle(request(payment))).success).toBe(true);
  });

  it("refuses a payment for one URL at another, even with the same price", async () => {
    const shop = world();
    const payment = await paidButUnused(shop);
    const other = "https://shop.test/report?id=2";
    const { response } = await sendPayment({ ...payment, url: other }, { fetch: shop.fetch });
    expect(response.status).toBe(402);
    expect(((await response.json()) as { error: string }).error).toBe("resource_mismatch");
    expect(shop.served).not.toHaveBeenCalled();
  });

  it("refuses a real payment that was made on other terms than the seller's", async () => {
    const shop = world();
    const payment = await paidButUnused(shop);
    const against = async (terms: Partial<PreparedBridgePayment["terms"]>) => {
      const copy = request(payment);
      Object.assign(copy.paymentRequirements, terms);
      Object.assign(copy.paymentPayload.accepted, terms);
      return (await facilitator.settle(copy)).errorReason;
    };
    expect(await against({ payTo: thief.address })).toBe("pay_to_mismatch");
    expect(await against({ asset: "USDC" })).toBe("asset_mismatch");
    expect(await against({ amount: String(SOL_PRICE + 1n) })).toBe("insufficient_amount");
    expect(await against({ amount: "0" })).toBe("insufficient_amount");
    // Through the paywall: money the thief sent to a wallet of their own.
    const own = world({ payTo: mainnetWalletFromSecretKey(fill(30)).address });
    const { response } = await sendPayment(payment, { fetch: own.fetch });
    expect(response.status).toBe(402);
    expect(own.served).not.toHaveBeenCalled();
  });

  it("refuses an edited authorization", async () => {
    const payment = await paidButUnused(world());
    for (const change of [{ resource: "https://shop.test/other" }, { amount: "1" }, { payTo: thief.address }, { asset: "USDC" }, { nonce: "x" }]) {
      const copy = request(payment);
      Object.assign(bridgeBody(copy).authorization.fields, change);
      expect((await facilitator.settle(copy)).success, JSON.stringify(change)).toBe(false);
    }
  });
});

describe("the facilitator checks the transaction itself", () => {
  const refused = async (change: (tx: MainnetTransaction, payment: PreparedBridgePayment) => void, limits: Partial<BridgePaymentOptions> = {}) => {
    const payment = await paidButUnused(world(), limits);
    change(landed(payment), payment);
    return (await facilitator.verify(request(payment))).invalidReason;
  };
  const inUsdc = { maxLamports: undefined, maxUsdc: USDC_PRICE };
  const last = <T>(list: T[]) => list[list.length - 1]!;

  it("wants the memo, from the Memo program, with exactly this hash", async () => {
    const reason = "authorization_not_in_transaction";
    expect(await refused((tx) => tx.transaction.message.instructions.pop())).toBe(reason);
    expect(await refused((tx) => (last(tx.transaction.message.instructions).programIdIndex = 1))).toBe(reason);
    expect(await refused((tx) => (last(tx.transaction.message.instructions).data = base58Encode(new TextEncoder().encode("pq402:00"))))).toBe(reason);
  });

  it.each<[string, string, string?]>([
    ["another payment's memo", `pq402:${"cd".repeat(32)}`],
    ["one of the first Memo program", `pq402:${"cd".repeat(32)}`, "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo"],
    ["one that only starts like it", "pq402:"],
    ["capitals", `PQ402:${"CD".repeat(32)}`],
    ["a space in front", ` pq402:${"cd".repeat(32)}`],
    ["a line break in it", `pq402\n:${"cd".repeat(32)}`],
    ["a zero-width space in it", `pq\u200b402:${"cd".repeat(32)}`],
    ["zero bytes in between", [..."pq402:cd"].join("\0")],
    ["fullwidth letters", "\uff50\uff51\uff14\uff10\uff12\uff1a" + "cd".repeat(32)],
    ["text in front", `invoice 7, pq402:${"cd".repeat(32)}`],
    ["data for another program", `\u0001pq402:${"cd".repeat(32)}`, thief.address],
  ])("takes no transfer that could pay twice: a second memo with %s", async (_name, text, program) => {
    const data = base58Encode(new TextEncoder().encode(text));
    const add = (tx: MainnetTransaction) => {
      const { accountKeys, instructions } = tx.transaction.message;
      if (program !== undefined) accountKeys.push(program);
      return { programIdIndex: program === undefined ? last(instructions).programIdIndex : accountKeys.length - 1, accounts: [], data };
    };
    expect(await refused((tx) => tx.transaction.message.instructions.push(add(tx)))).toBe("unexpected_transaction_contents");
    // The same from inside another program, which only the Memo programs count for.
    if (program === thief.address) return;
    expect(await refused((tx) => (tx.meta!.innerInstructions = [{ instructions: [add(tx)] }]))).toBe("unexpected_transaction_contents");
  });
  it("doesn't decode a huge memo from inside another program, and takes a transfer with an ordinary one", async () => {
    const inner = (tx: MainnetTransaction, text: string) => (tx.meta!.innerInstructions = [{ instructions: [{ programIdIndex: last(tx.transaction.message.instructions).programIdIndex, data: base58Encode(new TextEncoder().encode(text)) }] }]);
    expect(await refused((tx) => inner(tx, "x".repeat(3_000)))).toBe("unexpected_transaction_contents");
    expect(await refused((tx) => inner(tx, "thanks"))).toBeUndefined();
    expect(await refused((tx) => (tx.meta!.innerInstructions = null))).toBeUndefined();
  });

  it("wants a transfer to exactly payTo", async () => {
    const reason = "missing_mainnet_transfer";
    expect(await refused((tx) => (tx.transaction.message.accountKeys[1] = thief.address))).toBe(reason);
    expect(await refused((tx) => (tx.transaction.message.accountKeys[2] = usdcAccount(thief.address)), inUsdc)).toBe(reason);
    expect(await refused((tx) => tx.transaction.message.instructions.splice(2, 1))).toBe(reason);
    // Another token that looks just like USDC.
    expect(await refused((tx) => (tx.transaction.message.accountKeys[3] = thief.address), inUsdc)).toBe(reason);
  });

  it("wants the transfer itself to reach the seller, from a wallet that signed", async () => {
    const transfer = (tx: MainnetTransaction) => tx.transaction.message.instructions[2]!;
    expect(await refused((tx) => (transfer(tx).accounts = [0, 0]))).toBe("missing_mainnet_transfer");
    expect(await refused((tx) => (transfer(tx).accounts = [3, 1]))).toBe("unexpected_transaction_contents");
  });

  it("wants the whole amount, in the instruction and in the balances", async () => {
    const reason = "insufficient_amount";
    expect(await refused((tx) => (tx.meta!.postBalances[1]! -= 1))).toBe(reason);
    expect(await refused((tx) => (last(tx.meta!.postTokenBalances!).uiTokenAmount.amount = "249999"), inUsdc)).toBe(reason);
    const oneLamport = base58Encode(Uint8Array.of(2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0));
    expect(await refused((tx) => (tx.transaction.message.instructions[2]!.data = oneLamport))).toBe(reason);
    expect(await refused((tx) => (last(tx.meta!.postTokenBalances!).owner = thief.address), inUsdc)).toBe(reason);
    expect(await refused((tx) => (last(tx.meta!.postTokenBalances!).mint = thief.address), inUsdc)).toBe(reason);
  });

  it("refuses an underpaid transfer that carries the right memo", async () => {
    const shop = world();
    const payment = await prepareBridgePayment(URL_A, await shop.fetch(URL_A), {
      wallet: buyer, authorizationKey, rpc: chain.rpc(), maxLamports: SOL_PRICE, api: API, fetch: shop.fetch,
    });
    const body = payment.payload.payload as { authorization: { hash: string } };
    const cheap = await buyer.signTransaction(
      buildBridgeTransaction({ payer: buyer.address, payTo: seller, asset: "SOL", amount: SOL_PRICE - 1n, authorizationHash: body.authorization.hash, recentBlockhash: base58Encode(fill(8)) }),
    );
    const transaction = await chain.rpc().sendTransaction(cheap);
    const copy = request(payment);
    bridgeBody(copy).transaction = transaction;
    expect((await facilitator.settle(copy)).errorReason).toBe("insufficient_amount");
  });

  it("refuses two transfers to the seller, whose sum could be read twice", async () => {
    expect(
      await refused((tx) => tx.transaction.message.instructions.push(tx.transaction.message.instructions[2]!)),
    ).toBe("unexpected_transaction_contents");
  });

  it("refuses failed, foreign and undated transactions", async () => {
    expect(await refused((tx) => (tx.meta!.err = { InstructionError: [0, "x"] }))).toBe("transaction_failed");
    expect(await refused((tx) => (tx.transaction.signatures[0] = "other"))).toBe("invalid_payload");
    expect(await refused((tx) => (tx.meta = null))).toBe("invalid_payload");
    expect(await refused((tx) => (tx.blockTime = null))).toBe("mainnet_unavailable");
    expect(await refused((_tx, payment) => (chain.landed.get(payment.transaction)!.err = { x: 1 }))).toBe("transaction_failed");
  });

  it("refuses a transfer that landed after the authorization expired", async () => {
    expect(await refused((tx) => (tx.blockTime! += 601))).toBe("authorization_expired");
  });

  it("waits for finality, and takes the same proof once it is final", async () => {
    const payment = await paidButUnused(world());
    const entry = chain.landed.get(payment.transaction)!;
    entry.status = "confirmed";
    expect((await facilitator.settle(request(payment))).errorReason).toBe("transaction_not_finalized");
    entry.status = "finalized";
    expect((await facilitator.settle(request(payment))).success).toBe(true);
  });

  it("asks only a few times about a signature that nobody has seen", async () => {
    const payment = await paidButUnused(world());
    chain.landed.clear();
    chain.calls.length = 0;
    expect((await facilitator.verify(request(payment))).invalidReason).toBe("transaction_not_finalized");
    expect(chain.calls.filter((method) => method === "getSignatureStatuses")).toHaveLength(3);
  });

  it("fails closed without naming the RPC server when it is down or on another cluster", async () => {
    const payment = await paidButUnused(world());
    chain.before = () => {
      throw new TypeError(`fetch failed ${chain.url}`);
    };
    const down = await makeFacilitator().verify(request(payment));
    expect(down.invalidReason).toBe("mainnet_unavailable");
    expect(JSON.stringify([down, await makeFacilitator().getStatus()])).not.toMatch(/secret|mainnet\.test/);
    chain.before = () => undefined;
    chain.genesis = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
    expect((await makeFacilitator().verify(request(payment))).invalidReason).toBe("mainnet_unavailable");
  });

  it("still refuses an authorization with no transaction", async () => {
    const copy = request(await paidButUnused(world()));
    delete bridgeBody(copy).transaction;
    expect((await facilitator.settle(copy)).errorReason).toBe("bridge_transfer_unconfirmed");
  });
});

describe("the client never pays more, or for less, than agreed", () => {
  const signing = () => {
    const signTransaction = vi.fn(buyer.signTransaction);
    return { signTransaction, wallet: { address: buyer.address, signTransaction } };
  };

  it("refuses each asset unless its own limit covers the price", async () => {
    const { signTransaction, wallet } = signing();
    for (const limits of [
      { maxLamports: undefined },
      { maxLamports: SOL_PRICE - 1n },
      { maxLamports: SOL_PRICE - 1n, maxUsdc: USDC_PRICE - 1n },
    ]) {
      await expect(pay(world(), { wallet, ...limits })).rejects.toBeInstanceOf(PaymentLimitError);
    }
    // A generous SOL limit says nothing about USDC.
    await expect(pay(world({ priceLamports: undefined }), { wallet, maxLamports: 10n ** 12n })).rejects.toBeInstanceOf(PaymentLimitError);
    expect(signTransaction).not.toHaveBeenCalled();
    expect(chain.landed.size).toBe(0);
  });

  it("uses the asset that is within its limit", async () => {
    const result = await pay(world(), { maxLamports: 1n, maxUsdc: USDC_PRICE });
    expect(result.receipt!.fields.asset).toBe("USDC");
  });

  const tampered = (change: (body: { resource: { url: string }; accepts: Array<Record<string, unknown> & { extra: Record<string, unknown> }> }) => void) => {
    const shop = world();
    return {
      fetch: (async (input, init) => {
        const response = await shop.fetch(input, init);
        if (response.status !== 402) return response;
        const body = await response.json();
        change(body);
        return Response.json(body, { status: 402 });
      }) as typeof fetch,
    };
  };

  it.each([
    ["another URL", (body) => (body.resource.url = "https://shop.test/other"), /another URL/],
    ["another facilitator's receipt key", (body) => body.accepts.forEach((item) => (item.extra.receiptPublicKey = "AAAA")), /doesn't use the facilitator/],
    ["an address that Mainnet can't spend from", (body) => body.accepts.forEach((item) => (item.payTo = findTypedSignerAddress(facilitatorKeypair.publicKey).addressBase58)), /not an ordinary Mainnet wallet/],
    ["a price that isn't a number", (body) => body.accepts.forEach((item) => (item.amount = "1e3")), /price/],
    ["an unknown asset", (body) => body.accepts.forEach((item) => (item.asset = "constructor")), /doesn't accept/],
  ] as Array<[string, Parameters<typeof tampered>[0], RegExp]>)("refuses terms with %s, before signing", async (_name, change, message) => {
    const { signTransaction, wallet } = signing();
    await expect(pay(tampered(change), { wallet })).rejects.toThrow(message);
    expect(signTransaction).not.toHaveBeenCalled();
  });

  it.each([{ paymentFlow: "escrow" }, { paymentFlow: null }, { assetTransferMethod: "permit2" }])("skips an offer with %j, and refuses before signing if no other is left", async (extra) => {
    const { signTransaction, wallet } = signing();
    const beforeSign = vi.fn();
    const none = tampered((body) => body.accepts.forEach((item) => Object.assign(item.extra, extra)));
    await expect(pay(none, { wallet, beforeSign, maxUsdc: USDC_PRICE })).rejects.toThrow(/payment flow or asset transfer method/);
    expect(beforeSign).not.toHaveBeenCalled();
    expect(signTransaction).not.toHaveBeenCalled();
    const first = tampered((body) => Object.assign(body.accepts.find((item) => item.asset === "SOL")!.extra, extra));
    const answer = await first.fetch(URL_A);
    const payment = await prepareBridgePayment(URL_A, answer, { wallet: buyer, authorizationKey, rpc: chain.rpc(), maxLamports: SOL_PRICE, maxUsdc: USDC_PRICE, api: API, fetch: first.fetch });
    expect(payment.terms.asset).toBe("USDC");
  });

  it("pays terms that say they settle upfront", async () => {
    const upfront = tampered((body) => body.accepts.forEach((item) => (item.extra.paymentFlow = "upfront")));
    expect(await pay(upfront)).toMatchObject({ response: { status: 200 }, receiptProblem: null });
    expect(chain.landed.size).toBe(1);
  });

  it("refuses plain http and an RPC server that isn't on Mainnet, before signing", async () => {
    const { signTransaction, wallet } = signing();
    await expect(pay(world(), { wallet }, "http://shop.test/x")).rejects.toThrow(/https/);
    chain.genesis = "devnet";
    facilitator = makeFacilitator();
    const shop = world();
    const answer = Response.json(
      { x402Version: 2, resource: { url: URL_A }, accepts: [{ scheme: "exact", network: NETWORK_MAINNET_BRIDGE, amount: "1", asset: "SOL", payTo: seller, extra: { receiptPublicKey: Buffer.from(keys.mldsa65.publicKey).toString("base64") } }] },
      { status: 402 },
    );
    const status = { ...(await facilitator.getStatus()), modes: [NETWORK_MAINNET_BRIDGE] };
    const fetchImpl = (async () => Response.json(status)) as typeof fetch;
    await expect(prepareBridgePayment(URL_A, answer, { wallet, authorizationKey, rpc: chain.rpc(), maxLamports: 1n, api: API, fetch: fetchImpl })).rejects.toThrow(/not on Solana Mainnet/);
    expect((await shop.fetch(URL_A)).status).toBe(503);
    expect(signTransaction).not.toHaveBeenCalled();
  });

  it("refuses to pay itself, after a redirect, or while the facilitator has no replay protection", async () => {
    const { signTransaction, wallet } = signing();
    const own = tampered((body) => body.accepts.forEach((item) => (item.payTo = buyer.address)));
    await expect(pay(own, { wallet })).rejects.toThrow(/is the paying wallet/);

    const shop = world();
    const answer = await shop.fetch(URL_A);
    Object.defineProperty(answer, "redirected", { value: true });
    const options = { wallet, authorizationKey, rpc: chain.rpc(), maxLamports: SOL_PRICE, api: API, fetch: shop.fetch };
    await expect(prepareBridgePayment(URL_A, answer, options)).rejects.toThrow(/redirects/);

    const status = { ...(await facilitator.getStatus()), replayProtection: { store: "redis", ready: false } };
    const unready = (async () => Response.json(status)) as typeof fetch;
    await expect(prepareBridgePayment(URL_A, await shop.fetch(URL_A), { ...options, fetch: unready })).rejects.toThrow(/can't check Mainnet/);
    expect(signTransaction).not.toHaveBeenCalled();
  });

  it("doesn't send what a wallet changed, but allows a different fee", async () => {
    const rebuilt = (amount: bigint, payTo: string, computeUnitPrice?: bigint) => ({
      address: buyer.address,
      signTransaction: (wire: Uint8Array) => {
        const text = new TextDecoder().decode(wire);
        const authorizationHash = /pq402:([0-9a-f]{64})/.exec(text)![1]!;
        return buyer.signTransaction(buildBridgeTransaction({ payer: buyer.address, payTo, asset: "SOL", amount, authorizationHash, recentBlockhash: base58Encode(fill(8)), computeUnitPrice }));
      },
    });
    await expect(pay(world(), { wallet: rebuilt(SOL_PRICE + 1n, seller) })).rejects.toThrow(/changed the payment/);
    await expect(pay(world(), { wallet: rebuilt(SOL_PRICE, thief.address) })).rejects.toThrow(/changed the payment/);
    await expect(pay(world(), { wallet: { address: buyer.address, signTransaction: (wire) => wire } })).rejects.toThrow(/didn't sign/);
    expect(chain.landed.size).toBe(0);
    expect((await pay(world(), { wallet: rebuilt(SOL_PRICE, seller, 77n) })).response.status).toBe(200);
  });

  it("is never what the ordinary client does with a Bridge Mode price", async () => {
    const shop = world();
    const client = createPq402Client({ keys: { agent: agentFromKeypair(deriveMlDsa44Keypair(fill(3))) }, fetch: shop.fetch });
    await expect(client.fetch(URL_A)).rejects.toThrow(/bridgeFetch/);
    expect(chain.landed.size).toBe(0);
  });
});

describe("the buyer's clock", () => {
  const MINUTE = 60_000;
  /** Only the buyer's clock is off: the facilitator's status, the chain and the receipts have the right time. */
  const payAt = (minutes: number, change: (status: Record<string, unknown>) => void = () => undefined) => {
    const signTransaction = vi.fn(buyer.signTransaction);
    const shop = world();
    const real = Date.now.bind(Date);
    chain.now = real;
    clock = () => new Date(real());
    const clocked = (async (input, init) => {
      if (!String(input).endsWith("/status")) return shop.fetch(input, init);
      const status = { ...(await facilitator.getStatus()), startedAt: new Date(real() - 3_600_000).toISOString(), uptimeSeconds: 3600 } as Record<string, unknown>;
      change(status);
      return Response.json(status);
    }) as typeof fetch;
    vi.spyOn(Date, "now").mockImplementation(() => real() + minutes * MINUTE);
    return { signTransaction, paid: pay({ fetch: clocked }, { wallet: { address: buyer.address, signTransaction } }) };
  };
  afterEach(() => vi.restoreAllMocks());

  it.each([-6, -11, -60])("%i minutes off: refuses before the wallet signs", async (minutes) => {
    const { signTransaction, paid } = payAt(minutes);
    await expect(paid).rejects.toThrow(/clock and the facilitator's differ.*5 minutes behind, so nothing was signed\. Check it/);
    expect(signTransaction).not.toHaveBeenCalled();
    expect(chain.landed.size).toBe(0);
  });

  it.each([-4, 0, 60])("%i minutes off: pays once and gets a receipt", async (minutes) => {
    expect(await payAt(minutes).paid).toMatchObject({ response: { status: 200 }, receiptProblem: null });
    expect(chain.landed.size).toBe(1);
  });

  it.each(["startedAt", "uptimeSeconds"])("doesn't refuse if the status has no %s", async (name) => {
    expect((await payAt(-6, (status) => delete status[name]).paid).response.status).toBe(200);
    expect(chain.landed.size).toBe(1);
  });
});

describe("cancelling with init.signal", () => {
  const cancel = async (at: "status" | "beforeSign" | "wallet" | "onSigned" | "broadcast", server = false) => {
    const controller = new AbortController();
    const abort = (now: string) => void (now === at && controller.abort(new Error("user cancelled")));
    const shop = world();
    let posts = 0;
    const signTransaction = vi.fn((wire: Uint8Array) => {
      abort("wallet");
      return buyer.signTransaction(wire);
    });
    const onSigned = vi.fn(() => abort("onSigned"));
    chain.before = (method) => void (method === "sendTransaction" && abort("broadcast"));
    const fetchImpl = (async (input, init) => {
      if (init?.method === "POST") posts += 1;
      init?.signal?.throwIfAborted();
      const response = await shop.fetch(input, init);
      if (String(input).endsWith("/status")) abort("status");
      if (!server || response.status !== 402) return response;
      const body = (await response.json()) as { accepts: Array<{ extra: Record<string, unknown> }> };
      for (const { extra } of body.accepts) Object.assign(extra, { submit: "server", recentBlockhash: base58Encode(fill(8)), lastValidBlockHeight: 250 });
      return Response.json(body, { status: 402 });
    }) as typeof fetch;
    const error = await bridgeFetch(URL_A, { signal: controller.signal }, {
      wallet: { address: buyer.address, signTransaction },
      authorizationKey,
      rpc: chain.rpc(),
      maxLamports: SOL_PRICE,
      api: API,
      fetch: fetchImpl,
      beforeSign: () => abort("beforeSign"),
      onSigned,
    }).then(() => null, (reason: unknown) => reason);
    return { error, signTransaction, onSigned, posts, broadcasts: chain.calls.filter((method) => method === "sendTransaction").length };
  };

  it.each(["status", "beforeSign"] as const)("during %s: the wallet is never asked", async (at) => {
    const { error, signTransaction, broadcasts } = await cancel(at);
    expect(error).toMatchObject({ message: "user cancelled" });
    expect(signTransaction).not.toHaveBeenCalled();
    expect([broadcasts, chain.landed.size]).toEqual([0, 0]);
  });

  it.each([["wallet", false, 0], ["onSigned", false, 1], ["wallet", true, 0], ["onSigned", true, 1]] as const)("during %s, sent by the seller: %s. Nothing is sent", async (at, server, saved) => {
    const { error, onSigned, posts, broadcasts } = await cancel(at, server);
    expect(error).toBeInstanceOf(BridgePaymentError);
    expect(error).toMatchObject({ paid: "no", message: expect.stringMatching(/before anything was sent/) as string });
    expect(onSigned).toHaveBeenCalledTimes(saved);
    expect([posts, broadcasts, chain.landed.size]).toEqual([0, 0, 0]);
  });

  it("during the broadcast: says that it was paid", async () => {
    const { error, broadcasts } = await cancel("broadcast");
    expect(error).toMatchObject({ paid: "yes" });
    expect([broadcasts, chain.landed.size, chain.sol.get(seller)]).toEqual([1, 1, SOL_PRICE]);
  });
});

it("sends init.credentials with the payment too", async () => {
  const shop = world();
  const seen: Array<RequestCredentials | undefined> = [];
  const members = (async (input, init) => {
    if (String(input) !== URL_A) return shop.fetch(input, init);
    seen.push(init?.credentials);
    return init?.credentials === "include" ? shop.fetch(input, init) : new Response("log in", { status: 401 });
  }) as typeof fetch;
  const result = await bridgeFetch(URL_A, { credentials: "include" }, { wallet: buyer, authorizationKey, rpc: chain.rpc(), maxLamports: SOL_PRICE, api: API, fetch: members });
  expect(seen).toEqual(["include", "include"]);
  expect(result).toMatchObject({ response: { status: 200 }, receiptProblem: null });
  expect(chain.landed.size).toBe(1);
});

describe("after signing, the client says whether the money moved", () => {
  const failure = async (promise: Promise<unknown>) => {
    const error = await promise.then(() => null, (reason: unknown) => reason);
    expect(error).toBeInstanceOf(BridgePaymentError);
    return error as BridgePaymentError;
  };

  it("not paid: refused in simulation", async () => {
    chain.sol.set(buyer.address, 10n);
    expect((await failure(pay(world()))).paid).toBe("no");
  });

  it("not paid: never landed, and too late to land", async () => {
    chain.mode = "lost";
    const run = failure(pay(world(), { onSigned: () => void (chain.height = 251) }));
    expect((await run).paid).toBe("no");
  });

  it("finds a transfer that landed although the server's answer was lost", async () => {
    let lost = false;
    chain.before = (method) => {
      if (method === "getEpochInfo" && !lost) {
        lost = true;
        throw new TypeError("connection reset");
      }
    };
    expect((await pay(world())).response.status).toBe(200);
  });

  describe("if the RPC server refuses getEpochInfo", () => {
    const refuse = () => {
      chain.before = (method) => {
        if (method === "getEpochInfo") throw { code: -32601, message: "Method not found" };
      };
    };
    /** Each look at the clock is 20 seconds later. */
    const fast = async <T>(work: () => Promise<T>): Promise<T> => {
      const now = Date.now();
      let looks = 0;
      const time = vi.spyOn(Date, "now").mockImplementation(() => now + (looks += 1) * 20_000);
      return work().finally(() => time.mockRestore());
    };

    it("still finds a transfer that landed", async () => {
      const payment = await paidButUnused(world());
      refuse();
      await fast(() => broadcastBridgePayment(payment, chain.rpc()));
      expect(chain.landed.size).toBe(1);
    });

    it("never says that a missing one wasn't paid, however late it is", async () => {
      const payment = await paidButUnused(world());
      chain.landed.clear();
      chain.mode = "lost";
      chain.height = payment.lastValidBlockHeight + 1_000;
      refuse();
      chain.calls.length = 0;
      expect((await failure(fast(() => broadcastBridgePayment(payment, chain.rpc())))).paid).toBe("unknown");
      expect(chain.calls.filter((method) => method === "getSignatureStatuses").length).toBeGreaterThan(3);
    });
  });

  it("can broadcast the same payment again without paying twice", async () => {
    const shop = world();
    const payment = await paidButUnused(shop);
    await broadcastBridgePayment(payment, chain.rpc());
    expect(chain.sol.get(seller)).toBe(SOL_PRICE);
    expect((await sendPayment(payment, { fetch: shop.fetch })).receiptProblem).toBeNull();
  });

  /** An RPC client that can change each answer. */
  const rpcWith = (change: (method: string, result: { context: { slot: number }; value: unknown[] }) => void) =>
    new MainnetRpc({
      url: chain.url,
      pollMs: 1,
      fetch: async (url, init) => {
        const { method } = JSON.parse(String(init!.body)) as { method: string };
        const body = (await (await chain.fetch(url, init)).json()) as { result?: never };
        if (body.result) change(method, body.result);
        return Response.json(body);
      },
    });
  /** The first `misses` lookups reach a server that is far behind and hasn't seen the transaction yet. */
  const lagging = (misses: number) => {
    let looks = 0;
    return rpcWith((method, result) => {
      if (method === "getSignatureStatuses" && (looks += 1) <= misses) Object.assign(result, { context: { slot: 1 }, value: [null] });
    });
  };

  it.each([1, 5])("keeps looking when a repeat was already processed and %i lookups miss it", async (misses) => {
    const payment = await paidButUnused(world());
    chain.height = payment.lastValidBlockHeight + 1;
    await broadcastBridgePayment(payment, lagging(misses));
    expect([chain.landed.size, chain.sol.get(seller)]).toEqual([1, SOL_PRICE]);
  });

  it("doesn't know, rather than not paid, if an already processed payment is never found", async () => {
    const payment = await paidButUnused(world());
    chain.height = payment.lastValidBlockHeight + 1;
    const rpc = lagging(Infinity);
    const now = Date.now();
    let looks = 0;
    const time = vi.spyOn(Date, "now").mockImplementation(() => now + (looks += 1) * 20_000);
    const error = await failure(broadcastBridgePayment(payment, rpc)).finally(() => time.mockRestore());
    expect(error.paid).toBe("unknown");
    expect(error.message).toContain(payment.transaction);
    expect(chain.landed.size).toBe(1);
  });

  /** The node refuses every broadcast that it simulates from now on, whatever happened to an earlier one. */
  const refuseFromNow = (message: string) => {
    chain.calls.length = 0;
    chain.before = (method) => {
      if (method === "sendTransaction") throw { code: -32002, message: `Transaction simulation failed: ${message}` };
    };
  };
  const sends = () => chain.calls.filter((method) => method === "sendTransaction").length;

  it.each([
    ["Blockhash not found", 1, 151],
    ["Blockhash not found", 5, 0],
    ["insufficient funds for fee", 5, 0],
  ])("a repeat refused with %j finds the payment that %i lookups missed, %i blocks later", async (message, misses, blocks) => {
    const payment = await paidButUnused(world());
    chain.height += blocks;
    refuseFromNow(message);
    await broadcastBridgePayment(payment, lagging(misses));
    expect([sends(), chain.landed.size, chain.sol.get(seller)]).toEqual([1, 1, SOL_PRICE]);
  });

  it("a refused repeat is unknown while the transaction could still land", async () => {
    const payment = await paidButUnused(world());
    refuseFromNow("Blockhash not found");
    const now = Date.now();
    let looks = 0;
    const time = vi.spyOn(Date, "now").mockImplementation(() => now + (looks += 1) * 20_000);
    const error = await failure(broadcastBridgePayment(payment, lagging(Infinity))).finally(() => time.mockRestore());
    expect(error.paid).toBe("unknown");
    expect([sends(), chain.landed.size]).toEqual([1, 1]);
  });

  it("a refused repeat is not paid once the transaction can't land anymore", async () => {
    chain.mode = "lost";
    const shop = world();
    const payment = await prepareBridgePayment(URL_A, await shop.fetch(URL_A), { wallet: buyer, authorizationKey, rpc: chain.rpc(), maxLamports: SOL_PRICE, api: API, fetch: shop.fetch });
    chain.height = payment.lastValidBlockHeight + 1;
    refuseFromNow("Blockhash not found");
    const error = await failure(broadcastBridgePayment(payment, chain.rpc()));
    expect(error).toMatchObject({ paid: "no", message: expect.stringMatching(/no longer can.*Blockhash not found/) as string });
    expect(chain.calls.filter((method) => method === "getSignatureStatuses")).toHaveLength(3);
    expect([sends(), chain.landed.size]).toEqual([1, 0]);
  });

  it.each([0, 20, 40, 120])("a server %i slots behind never makes a payment that landed late look unpaid", async (behind) => {
    const payment = await paidButUnused(world());
    const landedAt = payment.lastValidBlockHeight;
    chain.height = landedAt + 1;
    refuseFromNow("Blockhash not found");
    // One server knows the height. Another answers the lookups, and catches up by five slots each time.
    const pool = rpcWith((method, result) => {
      if (method !== "getSignatureStatuses") return;
      result.context.slot = chain.height + 1 - behind;
      if (result.context.slot < landedAt) result.value = [null];
      chain.height += 5;
    });
    await broadcastBridgePayment(payment, pool);
    expect([sends(), chain.landed.size, chain.sol.get(seller)]).toEqual([1, 1, SOL_PRICE]);
  });

  it("a payment that was seen once is never unpaid because it is missing later", async () => {
    chain.mode = "confirmed";
    const shop = world();
    const payment = await prepareBridgePayment(URL_A, await shop.fetch(URL_A), { wallet: buyer, authorizationKey, rpc: chain.rpc(), maxLamports: SOL_PRICE, api: API, fetch: shop.fetch });
    let seen = 0;
    const rpc = rpcWith((method, result) => {
      if (method !== "getSignatureStatuses") return;
      if ((seen += 1) > 1) result.value = [null];
      chain.height = payment.lastValidBlockHeight + 1;
    });
    const now = Date.now();
    let looks = 0;
    const time = vi.spyOn(Date, "now").mockImplementation(() => now + (looks += 1) * 20_000);
    const error = await failure(broadcastBridgePayment(payment, rpc)).finally(() => time.mockRestore());
    expect(seen).toBeGreaterThan(4);
    expect(error.paid).toBe("unknown");
    expect(chain.landed.size).toBe(1);
  });

  it("bridgeFetch keeps looking if its own first broadcast is already processed", async () => {
    // Something between the client and the node sent the request twice, and the second answer came back.
    const rpc = lagging(2);
    const send = rpc.sendTransaction.bind(rpc);
    rpc.sendTransaction = async (wire) => {
      await send(wire);
      return send(wire);
    };
    expect(await pay(world(), { rpc })).toMatchObject({ response: { status: 200 }, receiptProblem: null });
    expect([sends(), chain.landed.size, chain.sol.get(seller)]).toEqual([2, 1, SOL_PRICE]);
  });

  it("not paid at once: the first broadcast of bridgeFetch is refused", async () => {
    const error = await failure(pay(world(), { onSigned: () => refuseFromNow("insufficient funds for fee") }));
    expect(error).toMatchObject({ paid: "no", message: expect.stringMatching(/Mainnet refused the transfer/) as string });
    expect([sends(), chain.calls.includes("getEpochInfo"), chain.landed.size]).toEqual([1, false, 0]);
  });

  it("paid, but the shop went away: the payment can be used later", async () => {
    const shop = world();
    const flaky = (async (input, init) => {
      if (init?.method === "POST") throw new TypeError("connection reset");
      return shop.fetch(input, init);
    }) as typeof fetch;
    const error = await failure(pay({ fetch: flaky }));
    expect(error.paid).toBe("yes");
    expect((await sendPayment(error.payment, { fetch: shop.fetch })).response.status).toBe(200);
    expect(chain.landed.size).toBe(1);
  });

  it("shows the proof again after a temporary refusal, without paying again", async () => {
    const claim = vi.spyOn(store, "claim").mockRejectedValueOnce(new Error("blip"));
    expect((await pay(world())).response.status).toBe(200);
    expect(claim).toHaveBeenCalledTimes(2);
    expect(chain.landed.size).toBe(1);
  });

  it.each(stuckBodies)("shows the proof again if cancelling the refusal's body %s", async (_, answer) => {
    const shop = world();
    let shown = 0;
    const flaky = (async (input, init) => {
      if (init?.method === "POST" && (shown += 1) < 3) return answer({ status: 503 });
      return shop.fetch(input, init);
    }) as typeof fetch;
    const result = await pay({ fetch: flaky });
    expect(result.receiptProblem).toBeNull();
    expect(shown).toBe(3);
    expect(chain.landed.size).toBe(1);
  }, 5_000);

  it("rejects a receipt for another URL, authorization or asset", async () => {
    const shop = world();
    const payment = await paidButUnused(shop);
    const settled = await facilitator.settle(request(payment));
    for (const change of [{ resource: "https://shop.test/x" }, { authorizationHash: "00" }, { asset: "USDC" }]) {
      const { signDeliveryReceipt } = await import("../src/index.js");
      const receipt = signDeliveryReceipt({ ...settled.receipt!.fields, ...change }, keys.mldsa65);
      const answer = (async () =>
        new Response("ok", { headers: { "x-pq402-receipt": Buffer.from(JSON.stringify(receipt)).toString("base64") } })) as typeof fetch;
      const result = await sendPayment(payment, { fetch: answer });
      expect(result.receiptProblem, JSON.stringify(change)).toMatch(/^for another/);
    }
  });
});

describe("a Bridge Mode paywall", () => {
  const setup = (options: Partial<PaywallOptions>) => () => world(options);

  it("refuses to start with an unclear or unsafe setup", () => {
    const pqAddress = findTypedSignerAddress(facilitatorKeypair.publicKey).addressBase58;
    expect(setup({ payTo: undefined })).toThrow(/payTo/);
    expect(setup({ payTo: pqAddress })).toThrow(/ordinary Mainnet wallet/);
    expect(setup({ networks: [NETWORK_MAINNET_BRIDGE, NETWORK_EDGENET_PQ] })).toThrow(/combined/);
    expect(setup({ networks: [NETWORK_MAINNET_BRIDGE, NETWORK_LOCAL_SIM] })).toThrow(/combined/);
    expect(setup({ priceLamports: undefined, priceUsdc: undefined })).toThrow(/priceLamports/);
    expect(setup({ priceUsdc: 0 })).toThrow(/priceUsdc/);
    expect(setup({ priceUsdc: 0.5 })).toThrow(/priceUsdc/);
    expect(setup({ facilitator: undefined, facilitatorUrl: "http://facilitator.test" })).toThrow(/https/);
    expect(setup({ facilitator: createFacilitator({ keys, rpc: new FakeRpc(), autoAirdrop: false }) })).toThrow(/mainnetRpc/);
    expect(setup({ origin: "https://shop.test/path" })).toThrow(/origin/);
    expect(setup({ networks: [NETWORK_EDGENET_PQ] })).toThrow(/priceUsdc/);
    expect(setup({ networks: ["solana" as never] })).toThrow(/Unknown network/);
  });

  it("needs a store that lasts", () => {
    expect(() => createFacilitator({ keys, rpc: new FakeRpc(), mainnetRpc: chain.rpc() })).toThrow(/payment store/);
    expect(() => createFacilitator({ keys, rpc: new FakeRpc(), store, network: NETWORK_LOCAL_SIM, mainnetRpc: chain.rpc() })).toThrow(/real money/);
  });

  it("asks nobody for money while Mainnet can't be checked", async () => {
    chain.health = "behind";
    const shop = world();
    const response = await shop.fetch(URL_A);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "mainnet_unavailable" });
  });

  it("names its public address when a proxy hides it", async () => {
    const paywall = createPaywall({ networks: [NETWORK_MAINNET_BRIDGE], payTo: seller, priceLamports: 5, facilitator, origin: "https://shop.test" });
    const body = (await (await paywall(new Request("http://10.0.0.7:3000/report?id=1"), () => new Response())).json()) as { resource: { url: string } };
    expect(body.resource.url).toBe(URL_A);
  });

  it("ignores a price that the buyer edits", async () => {
    const shop = world();
    const payment = await paidButUnused(shop);
    payment.payload.accepted = { ...payment.payload.accepted, amount: "1", payTo: thief.address };
    const { response } = await sendPayment(payment, { fetch: shop.fetch });
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    // Either refused, or served for the seller's own price. Never for the edited one.
    expect(response.status === 402 || chain.sol.get(seller) === SOL_PRICE).toBe(true);
    expect(body).not.toBeNull();
  });

  it("works through a hosted facilitator", async () => {
    const hosted = (async (input, init) => {
      const url = String(input);
      if (url.endsWith("/status")) return Response.json(await facilitator.getStatus());
      const body = JSON.parse(String(init!.body)) as FacilitatorRequest;
      return Response.json(url.endsWith("/verify") ? await facilitator.verify(body) : await facilitator.settle(body));
    }) as typeof fetch;
    const shop = world({ facilitator: undefined, facilitatorUrl: API, fetch: hosted });
    const result = await pay(shop, { maxLamports: undefined, maxUsdc: USDC_PRICE });
    expect(result.response.status).toBe(200);
    expect(result.receiptProblem).toBeNull();
    expect(chain.usdc.get(seller)).toBe(USDC_PRICE);
  });
});

it("reads only well-formed transactions with one signature", async () => {
  const wire = await buyer.signTransaction(
    buildBridgeTransaction({ payer: buyer.address, payTo: seller, asset: "USDC", amount: 1n, authorizationHash: "00".repeat(32), recentBlockhash: base58Encode(fill(8)) }),
  );
  expect(parseLegacyTransaction(wire).message.accountKeys).toContain(USDC_MINT);
  for (let length = 0; length < wire.length; length += 1) expect(() => parseLegacyTransaction(wire.subarray(0, length))).toThrow();
  expect(() => parseLegacyTransaction(Uint8Array.of(...wire, 0))).toThrow(/leftover/);
  const versioned = wire.slice();
  versioned[65] = 0x80;
  expect(() => parseLegacyTransaction(versioned)).toThrow(/legacy/);
});

it("checks both halves of an exported secret key", () => {
  const seed = fill(21);
  const publicKey = ed25519.getPublicKey(seed);
  expect(mainnetWalletFromSecretKey(Uint8Array.of(...seed, ...publicKey)).address).toBe(buyer.address);
  expect(() => mainnetWalletFromSecretKey(Uint8Array.of(...seed, ...fill(9)))).toThrow(/match/);
  expect(() => mainnetWalletFromSecretKey(new Uint8Array(31))).toThrow(/32 or 64/);
});
