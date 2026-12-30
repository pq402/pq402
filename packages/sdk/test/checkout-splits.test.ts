import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentFromKeypair,
  base58Encode,
  base64ToBytes,
  bridgeFetch,
  BridgePaymentError,
  buildBridgeTransaction,
  buildDualSignedPaymentMessage,
  checkSignedBridgeTransaction,
  createFacilitator,
  createPaymentPayload,
  customerCommitment,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  encodeHeaderJson,
  isCheckoutOrder,
  mainnetWalletFromSecretKey,
  MemoryPaymentStore,
  NETWORK_EDGENET_PQ,
  NETWORK_MAINNET_BRIDGE,
  orderDigest,
  parseTransactionV2,
  PAY_TO_SPLITS,
  paymentRecipients,
  prepareBridgePayment,
  preparePayment,
  SCHEME_EXACT_SPLIT,
  sendPayment,
  signBridgeAuthorization,
  splitAmounts,
  usdcAccount,
  verifyBridgeAuthorization,
  type BridgePaymentOptions,
  type CheckoutOrder,
  type Facilitator,
  type FacilitatorRequest,
  type PaymentRequirements,
  type SplitShare,
} from "../src/index.js";
import { createPayer } from "../src/agents/payer.js";
import { parseLegacyTransaction } from "../src/bridge/mainnet.js";
import { FakeRpc } from "./fake-rpc.js";
import { FakeMainnet } from "./fake-mainnet.js";
import { stallingServer, stuckBodies } from "./stuck-body.js";

const fill = (n: number) => new Uint8Array(32).fill(n);
const facilitatorKeypair = deriveMlDsa44Keypair(fill(1));
const keys = {
  mldsa44: { ...agentFromKeypair(facilitatorKeypair), keypair: facilitatorKeypair },
  mldsa65: deriveMlDsa65Keypair(fill(2)),
  ephemeral: false,
};
const buyer = mainnetWalletFromSecretKey(fill(21));
const agent = agentFromKeypair(deriveMlDsa44Keypair(fill(5)));
const agentAddress = base58Encode(agent.address);
const facilitatorAddress = base58Encode(keys.mldsa44.address);
const [seller, partner, platform] = [31, 32, 33].map((n) => mainnetWalletFromSecretKey(fill(n)).address) as [string, string, string];
const SHARES: SplitShare[] = [
  { payTo: seller, bps: 8_334 },
  { payTo: partner, bps: 1_333 },
  { payTo: platform, bps: 333 },
];
const authorizationKey = deriveMlDsa65Keypair(fill(24));
const URL_A = "https://pay.test/api/v1/pay/pl_1";
const API = "https://pay.test/api/v1";
const TOTAL = "1000003";
const BLOCKHASH = base58Encode(fill(8));

let chain: FakeMainnet;
let edgenet: FakeRpc;
let facilitator: Facilitator;
beforeEach(() => {
  chain = new FakeMainnet();
  chain.sol.set(buyer.address, 1_000_000_000n);
  chain.usdc.set(buyer.address, 5_000_000n);
  for (const wallet of [seller, partner, platform]) chain.usdc.set(wallet, 0n);
  edgenet = new FakeRpc();
  facilitator = createFacilitator({ keys, rpc: edgenet, store: new MemoryPaymentStore(), mainnetRpc: chain.rpc(), payTo: seller, autoAirdrop: false });
});

type Options = { asset?: "SOL" | "USDC"; network?: CheckoutOrder["network"]; shares?: SplitShare[] | null; extra?: Record<string, unknown> };
function orderFor({ asset = "SOL", network = NETWORK_MAINNET_BRIDGE, shares = SHARES }: Options = {}): CheckoutOrder {
  return {
    v: 1,
    checkoutId: "pl_1111111111111111",
    mode: "product",
    merchantName: "Example Shop",
    title: "Report",
    invoiceNumber: null,
    lineItems: [{ description: "Report", quantity: 1, unitAmount: "1000103" }],
    subtotal: "1000103",
    discount: "100",
    total: TOTAL,
    network,
    asset,
    payTo: seller,
    splits: shares && splitAmounts(TOTAL, shares),
    customerCommitment: null,
    creditSessionId: null,
  };
}
function termsFor(options: Options = {}): PaymentRequirements {
  const order = orderFor(options);
  const edgenetExtra = {
    feePayer: facilitatorAddress,
    feePayerPublicKey: Buffer.from(keys.mldsa44.publicKey).toString("base64"),
    feePayerBump: keys.mldsa44.bump,
  };
  return {
    scheme: order.splits ? SCHEME_EXACT_SPLIT : "exact",
    network: order.network,
    amount: TOTAL,
    asset: order.asset,
    payTo: order.splits ? PAY_TO_SPLITS : seller,
    maxTimeoutSeconds: 60,
    extra: {
      ...(order.network === NETWORK_EDGENET_PQ && edgenetExtra),
      receiptPublicKey: Buffer.from(keys.mldsa65.publicKey).toString("base64"),
      recentBlockhash: BLOCKHASH,
      lastValidBlockHeight: 250,
      ...(order.splits && { splits: order.splits }),
      order,
      orderDigest: orderDigest(order),
      ...options.extra,
    },
  };
}
const answer402 = (terms: PaymentRequirements, error?: string) =>
  Response.json({}, { status: 402, headers: { "payment-required": encodeHeaderJson({ x402Version: 2, error, resource: { url: URL_A }, accepts: [terms] }) } });

/** A seller that settles through the real facilitator, and sends the transfer itself if its terms say so. */
function shop(terms: PaymentRequirements, before: (request: FacilitatorRequest["paymentPayload"], call: number) => Response | void | Promise<Response | void> = () => undefined) {
  const bodies: Array<{ orderDigest?: string; paymentPayload: FacilitatorRequest["paymentPayload"] }> = [];
  const receipts = new Map<string, unknown>();
  const fetchImpl = (async (input, init) => {
    if (String(input) === `${API}/status`) return Response.json(await facilitator.getStatus());
    if (!init?.body) return answer402(terms);
    const body = JSON.parse(String(init.body)) as (typeof bodies)[0];
    bodies.push(body);
    const early = await before(body.paymentPayload, bodies.length);
    if (early) return early;
    const { transaction = "", signedTransaction } = body.paymentPayload.payload as { transaction?: string; signedTransaction?: string };
    if (signedTransaction && !chain.landed.has(transaction)) await chain.rpc().sendTransaction(base64ToBytes(signedTransaction));
    if (!receipts.has(transaction)) {
      const settled = await facilitator.settle({ x402Version: 2, paymentPayload: body.paymentPayload, paymentRequirements: terms });
      if (!settled.success) return answer402(terms, settled.errorReason);
      receipts.set(transaction, settled.receipt);
    }
    return Response.json({ ok: true }, { headers: { "x-pq402-receipt": encodeHeaderJson(receipts.get(transaction)) } });
  }) as typeof fetch;
  return { fetch: fetchImpl, bodies };
}
const bridge = (fetchImpl: typeof fetch, options: Partial<BridgePaymentOptions> = {}): BridgePaymentOptions => ({
  wallet: buyer,
  authorizationKey,
  rpc: chain.rpc(),
  maxLamports: BigInt(TOTAL),
  maxUsdc: BigInt(TOTAL),
  api: API,
  fetch: fetchImpl,
  ...options,
});

describe("splitAmounts", () => {
  it("rounds down and gives the rest to the first, so the shares always add up", () => {
    expect(splitAmounts(TOTAL, SHARES).map((item) => item.amount)).toEqual(["833403", "133300", "33300"]);
    for (let total = 31; total < 3_000; total += 7) {
      expect(splitAmounts(BigInt(total), SHARES).reduce((sum, item) => sum + BigInt(item.amount), 0n)).toBe(BigInt(total));
    }
  });

  it("refuses shares that aren't a whole, repeat a wallet or round to zero", () => {
    const two = (first: Partial<SplitShare>, second: Partial<SplitShare> = {}) =>
      [{ payTo: seller, bps: 5_000, ...first }, { payTo: partner, bps: 5_000, ...second }] as SplitShare[];
    expect(() => splitAmounts("10", two({}))).not.toThrow();
    for (const shares of [two({ bps: 4_999 }), two({ bps: 0 }, { bps: 10_000 }), two({ bps: 5_000.5 }, { bps: 4_999.5 }), two({ payTo: partner }), two({ payTo: "x" }), [SHARES[0]!], [...SHARES, SHARES[0]!], null as never]) {
      expect(() => splitAmounts("1000", shares)).toThrow();
    }
    expect(() => splitAmounts("10", SHARES)).toThrow("too small for this split");
    for (const total of ["0", "-1", "1.5", "01", "18446744073709551616"]) expect(() => splitAmounts(total, SHARES)).toThrow("The total");
  });
});

describe("order digests and commitments", () => {
  it("doesn't depend on the order of keys, and changes with every field", () => {
    const order = orderFor();
    expect(orderDigest(Object.fromEntries(Object.entries(order).reverse()) as unknown as CheckoutOrder)).toBe(orderDigest(order));
    const others = [{ title: "Other" }, { checkoutId: "pl_2" }, { merchantName: "x" }, { invoiceNumber: "1" }, { customerCommitment: "a".repeat(64) }];
    expect(new Set([order, ...others.map((change) => ({ ...order, ...change }))].map(orderDigest)).size).toBe(6);
  });

  it("accepts only complete orders whose sums are right", () => {
    const order = orderFor();
    expect(isCheckoutOrder(order)).toBe(true);
    const bad: unknown[] = [
      null, [], "x", { ...order, extra: 1 }, { ...order, total: "1" }, { ...order, discount: "0" }, { ...order, subtotal: "1000104" }, { ...order, v: 2 },
      { ...order, payTo: partner }, { ...order, splits: [...order.splits!].reverse() }, { ...order, lineItems: [] },
      { ...order, lineItems: [{ ...order.lineItems[0]!, note: "x" }] }, { ...order, lineItems: [{ ...order.lineItems[0]!, quantity: -1 }] }, { ...order, discount: "-1" },
    ];
    for (const value of bad) expect(isCheckoutOrder(value), JSON.stringify(value)).toBe(false);
    expect(() => orderDigest({ ...order, total: "1" })).toThrow("not a complete");
  });

  it("commits to the customer's details with a salt", () => {
    const details = { email: "buyer@example.com", orderId: "A-1" };
    const digest = customerCommitment(details, fill(1));
    expect(customerCommitment({ orderId: "A-1", email: "buyer@example.com" }, "01".repeat(32))).toBe(digest);
    expect(customerCommitment(details, fill(2))).not.toBe(digest);
    expect(customerCommitment({ email: "buyer@example.com" }, fill(1))).not.toBe(digest);
    expect(() => customerCommitment(details, new Uint8Array(31))).toThrow("salt");
    expect(() => customerCommitment(details, "xx")).toThrow("salt");
  });
});

describe("split terms", () => {
  it("refuses contradictions and unknown schemes", () => {
    const terms = termsFor();
    expect(paymentRecipients(terms)).toEqual({ payTo: seller, splits: splitAmounts(TOTAL, SHARES) });
    const bad: Array<Partial<PaymentRequirements>> = [
      { scheme: "exact" }, { scheme: "exact", payTo: seller }, { scheme: "upto" }, { payTo: seller }, { amount: "1000004" }, { extra: {} },
      { extra: { splits: splitAmounts(TOTAL, SHARES).map((item) => ({ ...item, note: "x" })) } },
      { extra: { splits: splitAmounts(TOTAL, SHARES).map((item, i) => ({ ...item, amount: i === 0 ? "1000003" : item.amount })) } },
    ];
    for (const change of bad) expect(() => paymentRecipients({ ...terms, ...change }), JSON.stringify(change)).toThrow();
  });
});

describe("a split on Edgenet", () => {
  const network = NETWORK_EDGENET_PQ;
  const signed = async (terms: PaymentRequirements) =>
    createPaymentPayload({ required: { x402Version: 2, resource: { url: URL_A }, accepts: [terms] }, requirements: terms, keys: { agent } });

  it("pays everyone in one transaction, with a receipt that names all of them and the order", async () => {
    const terms = termsFor({ network });
    const { fetch, bodies } = shop(terms);
    const payment = await preparePayment(URL_A, await fetch(URL_A), { signer: agent, api: API, fetch });
    const { receipt, receiptProblem } = await sendPayment(payment, { fetch });
    expect(receiptProblem).toBeNull();
    expect(receipt!.fields).toMatchObject({ payTo: seller, amount: TOTAL, splits: terms.extra!.splits, order: terms.extra!.orderDigest });
    expect(bodies[0]!.orderDigest).toBe(terms.extra!.orderDigest);
    expect(edgenet.sent).toHaveLength(1);
    const { instructions, addresses } = parseTransactionV2(edgenet.sent[0]!);
    expect(instructions.map((item) => base58Encode(addresses[item.accountIndexes[1]!]!))).toEqual([seller, partner, platform]);
  });

  it("never co-signs anything but exactly these transfers", async () => {
    const terms = termsFor({ network });
    const payload = await signed(terms);
    const settle = (requirements: PaymentRequirements, paymentPayload = payload) =>
      facilitator.settle({ x402Version: 2, paymentPayload: { ...paymentPayload, accepted: requirements }, paymentRequirements: requirements });
    const swapped = splitAmounts(TOTAL, [SHARES[0]!, SHARES[2]!, SHARES[1]!]);
    expect((await settle({ ...terms, extra: { ...terms.extra, splits: swapped } })).errorReason).toBe("split_mismatch");
    // One payment to the first recipient for the whole price, or for its share.
    expect((await settle({ ...terms, scheme: "exact", payTo: seller, extra: {} })).errorReason).toBe("insufficient_amount");
    expect((await settle({ ...terms, scheme: "exact", payTo: seller, amount: "833403", extra: {} })).errorReason).toBe("unexpected_transaction_contents");
    const single = await signed(termsFor({ network, shares: null }));
    expect((await settle(terms, single)).errorReason).toBe("split_mismatch");
    expect((await settle({ ...terms, extra: { ...terms.extra, orderDigest: "nope" } })).errorReason).toBe("invalid_payload");
    // The facilitator itself can't be a recipient of a split: it would be in the transaction twice.
    const own = splitAmounts(TOTAL, [SHARES[0]!, { payTo: facilitatorAddress, bps: 1_666 }]);
    expect((await settle({ ...terms, extra: { splits: own } })).success).toBe(false);
    expect(edgenet.sent).toHaveLength(0);
  });

  it.each([
    ["payer", agentAddress],
    ["fee payer", facilitatorAddress],
    ["System Program", "11111111111111111111111111111111"],
  ])("signs nothing if a recipient is the %s", async (_, address) => {
    const terms = termsFor({ network, shares: [{ payTo: seller, bps: 5_000 }, { payTo: address, bps: 5_000 }] });
    await expect(signed(terms)).rejects.toThrow("none can be the payer or the fee payer");
  });

  it("keeps the bytes of a payment to one recipient", () => {
    const input = { feePayer: fill(1), payer: fill(2), payTo: fill(3), lamports: 5n, recentBlockhash: fill(4) };
    const split = buildDualSignedPaymentMessage({ ...input, splits: [{ payTo: fill(3), lamports: 3n }, { payTo: fill(5), lamports: 2n }] });
    expect(split.message.length - buildDualSignedPaymentMessage(input).message.length).toBe(32 + 4 + 14);
    for (const splits of [[], [{ payTo: fill(3), lamports: 5n }], [{ payTo: fill(5), lamports: 3n }, { payTo: fill(3), lamports: 2n }], [{ payTo: fill(3), lamports: 5n }, { payTo: fill(5), lamports: 0n }], [{ payTo: fill(3), lamports: 5n }, { payTo: fill(5), lamports: 1n }]]) {
      expect(() => buildDualSignedPaymentMessage({ ...input, splits })).toThrow();
    }
  });
});

describe("a split on Mainnet", () => {
  it.each(["SOL", "USDC"] as const)("pays everyone in %s in one transaction", async (asset) => {
    const terms = termsFor({ asset });
    const { receipt, receiptProblem, payment } = await bridgeFetch(URL_A, undefined, bridge(shop(terms).fetch));
    expect(receiptProblem).toBeNull();
    const ledger = asset === "SOL" ? chain.sol : chain.usdc;
    expect([seller, partner, platform].map((wallet) => ledger.get(wallet))).toEqual([833_403n, 133_300n, 33_300n]);
    expect(chain.landed.size).toBe(1);
    expect(receipt!.fields).toMatchObject({ payTo: seller, amount: TOTAL, splits: terms.extra!.splits, order: terms.extra!.orderDigest });
    const { fields } = (payment!.payload.payload as { authorization: { fields: object } }).authorization;
    expect(fields).toMatchObject({ payTo: seller, amount: TOTAL, splits: terms.extra!.splits, order: terms.extra!.orderDigest });
  });

  const paid = async (asset: "SOL" | "USDC" = "SOL") => {
    const terms = termsFor({ asset });
    const payment = await prepareBridgePayment(URL_A, answer402(terms), bridge(shop(terms).fetch));
    await chain.rpc().sendTransaction(payment.signedTransaction);
    const verify = async (requirements = terms) =>
      (await facilitator.verify({ x402Version: 2, paymentPayload: { ...payment.payload, accepted: requirements }, paymentRequirements: requirements })).invalidReason;
    return { terms, verify, tx: chain.landed.get(payment.transaction)!.tx };
  };

  it("wants the terms, the authorization and the seller to agree on the split and the order", async () => {
    const { terms, verify } = await paid();
    expect(await verify()).toBeUndefined();
    expect(await verify({ ...terms, extra: { ...terms.extra, orderDigest: "a".repeat(64) } })).toBe("order_mismatch");
    expect(await verify({ ...terms, extra: { splits: terms.extra!.splits } })).toBe("order_mismatch");
    expect(await verify({ ...terms, scheme: "exact", payTo: seller, extra: { orderDigest: terms.extra!.orderDigest } })).toBe("split_mismatch");
    expect(await verify({ ...terms, extra: { ...terms.extra, splits: splitAmounts(TOTAL, [SHARES[0]!, SHARES[2]!, SHARES[1]!]) } })).toBe("split_mismatch");
  });

  it("wants every share in the instructions and in the balances", async () => {
    for (const asset of ["SOL", "USDC"] as const) {
      const first = await paid(asset);
      const { instructions } = first.tx.transaction.message;
      const [removed] = instructions.splice(3, 1);
      expect(await first.verify(), "a transfer is missing").toBe("missing_mainnet_transfer");
      instructions.splice(3, 0, removed!, removed!);
      expect(await first.verify(), "a transfer is there twice").toBe("unexpected_transaction_contents");
      instructions.splice(3, 1);
      expect(await first.verify()).toBeUndefined();
      [instructions[3]!.accounts, instructions[4]!.accounts] = [instructions[4]!.accounts, instructions[3]!.accounts];
      expect(await first.verify(), "two shares are swapped").toBe("split_mismatch");
    }
    const { tx, verify } = await paid();
    tx.meta!.postBalances[3]! += 1;
    expect(await verify(), "more arrived than the share").toBe("split_mismatch");
    tx.meta!.postBalances[3]! -= 2;
    expect(await verify(), "less arrived").toBe("split_mismatch");
  });

  it("refuses anything else that touches a recipient", async () => {
    const { tx, verify } = await paid("USDC");
    const { instructions, accountKeys } = tx.transaction.message;
    accountKeys.push(partner);
    instructions.push({ programIdIndex: accountKeys.indexOf(usdcAccount(seller)), accounts: [0, accountKeys.length - 1], data: "" });
    expect(await verify()).toBe("unexpected_transaction_contents");
  });

  it.each([buyer.address, base58Encode(keys.mldsa44.address)])("signs nothing if a recipient is %s", async (address) => {
    const terms = termsFor({ shares: [{ payTo: seller, bps: 5_000 }, { payTo: address, bps: 5_000 }] });
    const wallet = { address: buyer.address, signTransaction: vi.fn() };
    await expect(prepareBridgePayment(URL_A, answer402(terms), bridge(shop(terms).fetch, { wallet }))).rejects.toThrow("The seller's address");
    expect(wallet.signTransaction).not.toHaveBeenCalled();
  });
});

describe("the reference", () => {
  const input = { payer: buyer.address, payTo: seller, amount: BigInt(TOTAL), authorizationHash: "a".repeat(64), recentBlockhash: BLOCKHASH };
  const reference = base58Encode(fill(77));

  it.each([["SOL", undefined], ["USDC", undefined], ["SOL", splitAmounts(TOTAL, SHARES)], ["USDC", splitAmounts(TOTAL, SHARES)]] as const)(
    "is a read-only account of the first %s transfer, and the payment still passes",
    async (asset, splits) => {
      const wire = buildBridgeTransaction({ ...input, asset, splits, reference });
      const { message } = parseLegacyTransaction(wire);
      const index = message.accountKeys.indexOf(reference);
      expect(index).toBe(message.accountKeys.length - 1);
      expect(message.instructions.map((item) => item.accounts.includes(index))).toEqual([false, false, true, ...(splits ? [false, false] : []), false]);
      const signed = await buyer.signTransaction(wire);
      expect(signed.length).toBeLessThanOrEqual(1_232);
      expect(checkSignedBridgeTransaction(signed, { ...input, asset, splits })).toMatchObject({ payer: buyer.address, recentBlockhash: BLOCKHASH });
    },
  );

  it("can't be an address that has another part in the payment", () => {
    for (const taken of [buyer.address, seller, "11111111111111111111111111111111"]) {
      expect(() => buildBridgeTransaction({ ...input, asset: "SOL", reference: taken })).toThrow("reference");
    }
  });

  it("checks a signed transaction before it is sent", async () => {
    const wire = buildBridgeTransaction({ ...input, asset: "SOL" });
    const expected = { ...input, asset: "SOL" };
    const reason = (signed: Uint8Array, change: object = {}) => {
      const result = checkSignedBridgeTransaction(signed, { ...expected, ...change });
      return "reason" in result ? result.reason : null;
    };
    const signed = await buyer.signTransaction(wire);
    expect(reason(signed)).toBeNull();
    expect(reason(wire)).toBe("invalid_transfer_signature");
    expect(reason(signed, { amount: 1n })).toBe("insufficient_amount");
    expect(reason(signed, { payer: seller })).toBe("payer_mismatch");
    expect(reason(signed, { payTo: partner })).toBe("missing_mainnet_transfer");
    expect(reason(signed, { authorizationHash: "b".repeat(64) })).toBe("authorization_not_in_transaction");
    for (const junk of [new Uint8Array(), new Uint8Array(1_233), signed.slice(0, 100), new Uint8Array(200).fill(255)]) expect(reason(junk)).toBe("invalid_payload");
  });
});

describe("the authorization's new fields", () => {
  const fields = { payTo: seller, amount: TOTAL, asset: "SOL", resource: URL_A, nonce: "n", expiresAt: "2099-01-01T00:00:00.000Z" };
  it("are signed, checked, and absent without splits or an order", () => {
    expect(Object.keys(signBridgeAuthorization({ ...fields, splits: undefined, order: undefined }, authorizationKey).fields)).toHaveLength(8);
    const signed = signBridgeAuthorization({ ...fields, splits: splitAmounts(TOTAL, SHARES), order: "a".repeat(64) }, authorizationKey);
    expect(verifyBridgeAuthorization(signed)).toEqual({ valid: true });
    for (const change of [{ order: "b".repeat(64) }, { splits: undefined }, { order: undefined }]) {
      expect(verifyBridgeAuthorization({ ...signed, fields: { ...signed.fields, ...change } }).reason).toBe("invalid_signature");
    }
    for (const change of [{ order: "x" }, { splits: [] }, { splits: splitAmounts("10000", SHARES) }, { payTo: partner }] as object[]) {
      expect(verifyBridgeAuthorization({ ...signed, fields: { ...signed.fields, ...change } }).reason).toBe("invalid_authorization");
      expect(() => signBridgeAuthorization({ ...signed.fields, ...change }, authorizationKey)).toThrow();
    }
  });
});

describe("the order in payment terms", () => {
  const tamper: Array<[string, (terms: PaymentRequirements) => void]> = [
    ["a changed line", (t) => ((t.extra!.order as CheckoutOrder).title = "Something cheaper")],
    ["another digest", (t) => (t.extra!.orderDigest = "a".repeat(64))],
    ["no document", (t) => delete t.extra!.order],
    ["no digest", (t) => delete t.extra!.orderDigest],
    ["another total", (t) => rebind(t, { lineItems: [{ description: "x", quantity: 1, unitAmount: "5" }], subtotal: "5", discount: "0", total: "5", splits: null })],
    ["another recipient", (t) => rebind(t, { payTo: partner, splits: splitAmounts(TOTAL, [SHARES[1]!, { payTo: seller, bps: 8_667 }]) })],
    ["no splits", (t) => rebind(t, { splits: null })],
    ["another asset", (t) => rebind(t, { asset: "USDC" })],
    ["another network", (t) => rebind(t, { network: t.network === NETWORK_EDGENET_PQ ? NETWORK_MAINNET_BRIDGE : NETWORK_EDGENET_PQ })],
  ];
  function rebind(terms: PaymentRequirements, change: Partial<CheckoutOrder>) {
    const order = { ...(terms.extra!.order as CheckoutOrder), ...change };
    Object.assign(terms.extra!, { order, orderDigest: orderDigest(order) });
  }

  it.each(tamper)("with %s, nothing is signed", async (_, change) => {
    const wallet = { address: buyer.address, signTransaction: vi.fn() };
    const mainnet = structuredClone(termsFor());
    change(mainnet);
    await expect(prepareBridgePayment(URL_A, answer402(mainnet), bridge(shop(mainnet).fetch, { wallet }))).rejects.toThrow("The order doesn't match");
    expect(wallet.signTransaction).not.toHaveBeenCalled();
    const test = structuredClone(termsFor({ network: NETWORK_EDGENET_PQ }));
    change(test);
    await expect(preparePayment(URL_A, answer402(test), { signer: agent, api: API, fetch: shop(test).fetch })).rejects.toThrow("The order doesn't match");
  });

  it("is checked in the receipt", async () => {
    const terms = termsFor();
    const { fetch } = shop(terms);
    const payment = await prepareBridgePayment(URL_A, answer402(terms), bridge(fetch));
    await chain.rpc().sendTransaction(payment.signedTransaction);
    const result = await sendPayment(payment, { fetch });
    expect(result.receiptProblem).toBeNull();
    const copy = structuredClone(payment);
    rebind(copy.terms, { title: "Other" });
    const again = (async () => new Response("", { headers: result.response.headers })) as typeof fetch;
    expect((await sendPayment(copy, { fetch: again })).receiptProblem).toBe("for another order");
    const without = { ...payment, terms: { ...payment.terms, scheme: "exact", payTo: seller, extra: {} } };
    expect((await sendPayment(without, { fetch: again })).receiptProblem).toBe("for another split");
  });
});

describe("a seller that sends the transfer itself", () => {
  const submit = { submit: "server" };

  it("gets the signed transaction, and the buyer needs no RPC server", async () => {
    const terms = termsFor({ extra: submit });
    const { fetch, bodies } = shop(terms);
    const result = await bridgeFetch(URL_A, undefined, bridge(fetch, { rpc: undefined }));
    expect(result.receiptProblem).toBeNull();
    const payload = bodies[0]!.paymentPayload.payload as { signedTransaction: string; transaction: string };
    expect(Buffer.from(result.payment!.signedTransaction).toString("base64")).toBe(payload.signedTransaction);
    expect(parseLegacyTransaction(result.payment!.signedTransaction).recentBlockhash).toBe(BLOCKHASH);
    expect(result.payment!.lastValidBlockHeight).toBe(250);
    expect(chain.landed.size).toBe(1);
  });

  it("is asked again with the same payment after a lost or unclear answer, and money moves once", async () => {
    const terms = termsFor({ extra: submit });
    const unclear: Array<() => Response> = [
      () => { throw new TypeError("fetch failed"); },
      () => Response.json({ ok: false, error: "x", charged: "unknown" }, { status: 409 }),
      () => new Response("gateway", { status: 502 }),
      () => answer402(terms, "transaction_not_finalized"),
    ];
    const { fetch, bodies } = shop(terms, async ({ payload }, call) => {
      if (call === 1) await chain.rpc().sendTransaction(base64ToBytes((payload as { signedTransaction: string }).signedTransaction));
      return unclear[call - 1]?.();
    });
    const result = await bridgeFetch(URL_A, undefined, bridge(fetch));
    expect(result.receiptProblem).toBeNull();
    expect(bodies).toHaveLength(5);
    expect(new Set(bodies.map((item) => JSON.stringify(item))).size).toBe(1);
    expect(chain.landed.size).toBe(1);
  });

  it.each(stuckBodies)("is asked again if cancelling an unclear answer's body %s, and the error keeps the payment", async (_, answer) => {
    const terms = termsFor({ extra: submit });
    const once = shop(terms, (_payment, call) => (call === 1 ? answer({ status: 502 }) : undefined));
    expect((await bridgeFetch(URL_A, undefined, bridge(once.fetch))).receiptProblem).toBeNull();
    expect(once.bodies).toHaveLength(2);
    expect(chain.landed.size).toBe(1);

    let last: Response | undefined;
    const always = shop(terms, () => (last = answer({ status: 502 })));
    const cancelled = vi.spyOn(ReadableStream.prototype, "cancel");
    const error = await bridgeFetch(URL_A, undefined, bridge(always.fetch)).catch((cause: unknown) => cause as BridgePaymentError);
    expect(cancelled.mock.contexts).toContain(last!.body);
    cancelled.mockRestore();
    expect(error).toMatchObject({ name: "BridgePaymentError", paid: "unknown", payment: { transaction: expect.any(String) } });
    expect(always.bodies).toHaveLength(60);
    expect(new Set(always.bodies.map((item) => JSON.stringify(item))).size).toBe(1);
  }, 5_000);

  it("doesn't wait forever for a refusal that never ends, and the error keeps the payment", async () => {
    const stall = await stallingServer();
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    try {
      const terms = termsFor({ extra: submit });
      const { fetch, bodies } = shop(terms, () => stall.answer({ status: 409 }));
      const error = await stall.wait(bridgeFetch(URL_A, undefined, bridge(fetch)).catch((cause: unknown) => cause as BridgePaymentError));
      expect(error).toMatchObject({ name: "BridgePaymentError", paid: "unknown", payment: { transaction: expect.any(String) } });
      expect(bodies).toHaveLength(2);
      expect(new Set(bodies.map((item) => JSON.stringify(item))).size).toBe(1);

      // One that ends in time is still a clear answer, and the caller can read it.
      const slow = shop(terms, () => stall.answer({ status: 410 }));
      const result = await stall.wait(bridgeFetch(URL_A, undefined, bridge(slow.fetch)), { afterMs: 100_000, body: '"link_paused"}' });
      expect(result).toMatchObject({ receipt: null, receiptProblem: "missing or unreadable", payment: { transaction: expect.any(String) } });
      expect(await result.response.json()).toEqual({ error: "link_paused" });
      expect(slow.bodies).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      stall.close();
    }
  }, 10_000);

  it("returns a clear refusal at once, without calling it paid", async () => {
    const terms = termsFor({ extra: submit });
    const { fetch, bodies } = shop(terms, () => Response.json({ ok: false, error: "link_paused", charged: false }, { status: 410 }));
    const result = await bridgeFetch(URL_A, undefined, bridge(fetch));
    expect(bodies).toHaveLength(1);
    expect(result.response.status).toBe(410);
    expect(await result.response.json()).toMatchObject({ error: "link_paused" });
    expect(result.receipt).toBeNull();
  });

  it("leaves the outcome unknown if no answer ever comes, unless Mainnet shows it", async () => {
    const terms = termsFor({ extra: submit });
    const silent = shop(terms, () => { throw new TypeError("fetch failed"); });
    const error = await bridgeFetch(URL_A, undefined, bridge(silent.fetch)).catch((cause: unknown) => cause as BridgePaymentError);
    expect(error).toMatchObject({ name: "BridgePaymentError", paid: "unknown" });
    const lands = shop(terms, async ({ payload }, call) => {
      if (call === 1) await chain.rpc().sendTransaction(base64ToBytes((payload as { signedTransaction: string }).signedTransaction));
      throw new TypeError("fetch failed");
    });
    expect(await bridgeFetch(URL_A, undefined, bridge(lands.fetch)).catch((cause: unknown) => cause)).toMatchObject({ paid: "yes" });
  });

  it("is refused if its terms are incomplete or unknown", async () => {
    for (const [extra, message] of [
      [{ submit: "other" }, "isn't supported"],
      [{ ...submit, recentBlockhash: "x" }, "no valid recent blockhash"],
      [{ ...submit, recentBlockhash: 5 }, "no valid recent blockhash"],
      [{ ...submit, lastValidBlockHeight: "250" }, "no valid recent blockhash"],
    ] as const) {
      const terms = termsFor({ extra });
      await expect(bridgeFetch(URL_A, undefined, bridge(shop(terms).fetch))).rejects.toThrow(message);
    }
    const terms = termsFor();
    await expect(bridgeFetch(URL_A, undefined, bridge(shop(terms).fetch, { rpc: undefined }))).rejects.toThrow("needs `rpc`");
    expect(chain.landed.size).toBe(0);
  });

  it("keeps an agent's budget reserved until a receipt proves the payment", async () => {
    const run = async (before?: Parameters<typeof shop>[1]) => {
      const terms = termsFor({ extra: submit });
      const { wallet, rpc, api } = bridge(fetch);
      const payer = createPayer({
        allowedOrigins: ["https://pay.test"], maxPerCall: 0n, budget: 0n, fetch: shop(terms, before).fetch,
        mainnet: { wallet, rpc, api, authorizationKey, maxPerCall: { lamports: 2_000_000n }, budget: { lamports: 1_500_000n } },
      });
      const request = () => payer.request({ url: URL_A, method: "GET", headers: new Headers() });
      const { payment } = await request();
      await expect(request()).rejects.toMatchObject({ code: "over_budget" });
      return payment!;
    };
    const paid = await run();
    expect(paid).toMatchObject({ paid: "yes", payTo: seller, amount: TOTAL });
    expect(paid.splits).toHaveLength(3);
    expect(await run(() => Response.json({ charged: false }, { status: 410 }))).toMatchObject({ paid: "unknown", receipt: null });
  });
});

it("terms without an order or a split work as before, and the body is only the payment", async () => {
  const terms = termsFor({ shares: null });
  terms.extra = { receiptPublicKey: terms.extra!.receiptPublicKey };
  const { fetch, bodies } = shop(terms);
  const { receiptProblem, receipt } = await bridgeFetch(URL_A, undefined, bridge(fetch));
  expect(receiptProblem).toBeNull();
  expect(Object.keys(bodies[0]!)).toEqual(["paymentPayload"]);
  expect(Object.keys(bodies[0]!.paymentPayload.payload)).toEqual(["mode", "authorization", "transaction"]);
  expect(Object.keys(receipt!.fields)).not.toContain("order");
});
