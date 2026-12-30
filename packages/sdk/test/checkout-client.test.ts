import { inspect } from "node:util";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentFromKeypair,
  base58Encode,
  base64ToBytes,
  bytesToBase64,
  CheckoutError,
  createCheckoutSession,
  createFacilitator,
  createPaymentLink,
  createUnlockKey,
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  encodeHeaderJson,
  generateMerchantToken,
  getCheckout,
  mainnetWalletFromSecretKey,
  MemoryPaymentStore,
  NETWORK_EDGENET_PQ,
  NETWORK_MAINNET_BRIDGE,
  orderDigest,
  payCheckout,
  sendPayment,
  sessionIdOf,
  sessionRequestHash,
  signSessionVoucher,
  verifyCheckoutReceipt,
  verifySessionOpen,
  verifySessionVoucher,
  type CheckoutOrder,
  type Facilitator,
  type FacilitatorRequest,
  type PaymentLinkInput,
  type PaymentRequirements,
  type SignedSessionOpen,
} from "../src/index.js";
import { FakeRpc } from "./fake-rpc.js";
import { FakeMainnet } from "./fake-mainnet.js";
import { stallingServer, stuckBodies } from "./stuck-body.js";

const fill = (n: number) => new Uint8Array(32).fill(n);
const facilitatorKeypair = deriveMlDsa44Keypair(fill(1));
const keys = { mldsa44: { ...agentFromKeypair(facilitatorKeypair), keypair: facilitatorKeypair }, mldsa65: deriveMlDsa65Keypair(fill(2)), ephemeral: false };
const buyer = mainnetWalletFromSecretKey(fill(21));
const seller = mainnetWalletFromSecretKey(fill(22)).address;
const signer = agentFromKeypair(deriveMlDsa44Keypair(fill(5)));
const API = "https://pay.test/api/v1";
const ID = "pl_abcdefghijkmnopq";
const TOTAL = "1000";
const mainnet = { wallet: buyer, authorizationKey: deriveMlDsa65Keypair(fill(24)), maxUsdc: 1_000n };

let chain: FakeMainnet;
let edgenet: FakeRpc;
let facilitator: Facilitator;
beforeEach(() => {
  vi.useRealTimers();
  chain = new FakeMainnet();
  chain.sol.set(buyer.address, 1_000_000_000n);
  chain.usdc.set(buyer.address, 5_000_000n);
  chain.usdc.set(seller, 0n);
  edgenet = new FakeRpc();
  facilitator = createFacilitator({ keys, rpc: edgenet, store: new MemoryPaymentStore(), mainnetRpc: chain.rpc(), payTo: seller, autoAirdrop: false });
});

interface Quoted { promoCode?: string; credit?: SignedSessionOpen; customer?: object; orderDigest?: string; paymentPayload?: FacilitatorRequest["paymentPayload"] }
interface World { network?: CheckoutOrder["network"]; mode?: CheckoutOrder["mode"]; onPaid?: (call: number) => Response | void; change?: (terms: PaymentRequirements, body: Quoted) => void }

/** The checkout API as the brief describes it, over the real facilitator. The site's own tests run the real routes. */
function world({ network = NETWORK_EDGENET_PQ, mode = "product", onPaid = () => undefined, change = () => undefined }: World = {}) {
  const bodies: Quoted[] = [];
  const orders = new Map<string, PaymentRequirements>();
  const receipts = new Map<string, unknown>();
  let paidCalls = 0;
  const fetchImpl = (async (input, init) => {
    const url = String(input);
    if (url === `${API}/status`) return Response.json(await facilitator.getStatus());
    if (url !== `${API}/pay/${ID}`) return Response.json({ ok: false, error: "checkout_not_found", message: "No such checkout.", charged: false }, { status: 404 });
    const body = JSON.parse(String(init!.body)) as Quoted;
    bodies.push(body);
    if (!body.paymentPayload) {
      const terms = termsFor(network, mode, body);
      orders.set(String(terms.extra!.orderDigest), terms);
      change(terms, body);
      return Response.json({}, { status: 402, headers: { "payment-required": encodeHeaderJson({ x402Version: 2, resource: { url }, accepts: [terms] }) } });
    }
    const early = onPaid((paidCalls += 1));
    const terms = orders.get(body.orderDigest!)!;
    const payload = body.paymentPayload.payload as { transaction: string; signedTransaction?: string };
    if (!receipts.has(payload.transaction)) {
      if (payload.signedTransaction) await chain.rpc().sendTransaction(base64ToBytes(payload.signedTransaction));
      const settled = await facilitator.settle({ x402Version: 2, paymentPayload: body.paymentPayload, paymentRequirements: terms });
      if (!settled.success) throw new Error(settled.errorReason);
      receipts.set(payload.transaction, settled.receipt);
    }
    return early ?? Response.json({ ok: true, redirectUrl: "https://shop.example/thanks" }, { headers: { "x-pq402-receipt": encodeHeaderJson(receipts.get(payload.transaction)) } });
  }) as typeof fetch;
  return { fetch: fetchImpl, bodies };
}

function termsFor(network: CheckoutOrder["network"], mode: CheckoutOrder["mode"], { promoCode, credit, customer }: Quoted): PaymentRequirements {
  const asset = network === NETWORK_MAINNET_BRIDGE ? "USDC" : "SOL";
  const discount = promoCode === "TENOFF" ? "100" : "0";
  const total = String(BigInt(TOTAL) - BigInt(discount));
  const order: CheckoutOrder = {
    v: 1, checkoutId: ID, mode, merchantName: "Example Shop", title: "Report", invoiceNumber: null,
    lineItems: [{ description: "Report", quantity: 1, unitAmount: TOTAL }], subtotal: TOTAL, discount, total, network, asset, payTo: seller, splits: null,
    customerCommitment: customer ? "c".repeat(64) : null, creditSessionId: credit ? sessionIdOf(credit.fields) : null,
  };
  return {
    scheme: "exact", network, asset, amount: total, payTo: seller, maxTimeoutSeconds: 60,
    extra: {
      feePayer: base58Encode(keys.mldsa44.address), feePayerPublicKey: bytesToBase64(keys.mldsa44.publicKey), feePayerBump: keys.mldsa44.bump,
      receiptPublicKey: bytesToBase64(keys.mldsa65.publicKey), recentBlockhash: base58Encode(crypto.getRandomValues(new Uint8Array(32))), lastValidBlockHeight: 250,
      ...(network === NETWORK_MAINNET_BRIDGE && { submit: "server" }), ...(customer && { customerSalt: "d".repeat(64) }),
      ...(mode === "agent-credits" && { credit: { facilitator: seller, cap: total, lifetimeSeconds: 3_600 } }),
      // Credit is ordered with the session that it is for.
      ...((mode !== "agent-credits" || credit) && { order, orderDigest: orderDigest(order) }),
    },
  };
}
const failure = (promise: Promise<unknown>) => promise.then(() => { throw new Error("It didn't fail"); }, (error: unknown) => error as CheckoutError);

describe("payCheckout", () => {
  it.each([ID, `https://pay.test/pay/${ID}`, `${API}/pay/${ID}`])("pays %s on Edgenet and proves the order", async (checkout) => {
    const { fetch, bodies } = world();
    const paid = await payCheckout(checkout, { api: API, fetch, signer, promoCode: "TENOFF", customer: { email: "buyer@example.com" } });
    expect(paid.order).toMatchObject({ checkoutId: ID, total: "900", discount: "100" });
    expect(paid.id).toBe(paid.receipt.hash);
    expect(verifyCheckoutReceipt(paid, keys.mldsa65.publicKey)).toEqual({ valid: true });
    expect(paid).toMatchObject({ redirectUrl: "https://shop.example/thanks", customerSalt: "d".repeat(64) });
    expect(paid.credit).toBeUndefined();
    expect(bodies[1]).toMatchObject({ orderDigest: orderDigest(paid.order) });
    expect(edgenet.sent).toHaveLength(1);
  });

  it("pays on Mainnet without an RPC server of its own", async () => {
    const { fetch } = world({ network: NETWORK_MAINNET_BRIDGE });
    const onSigned = vi.fn();
    // A browser's own fetch must not be called as a method.
    const native = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
      return this === undefined ? fetch(input, init) : Promise.reject(new TypeError("Illegal invocation"));
    } as typeof fetch;
    const paid = await payCheckout(ID, { api: API, fetch: native, ...mainnet, onSigned });
    expect(verifyCheckoutReceipt(paid, keys.mldsa65.publicKey)).toEqual({ valid: true });
    expect(chain.usdc.get(seller)).toBe(1_000n);
    expect(onSigned).toHaveBeenCalledTimes(1);
  });

  it("needs a wallet, a key and a limit for real money", async () => {
    const { fetch, bodies } = world({ network: NETWORK_MAINNET_BRIDGE });
    await expect(payCheckout(ID, { api: API, fetch })).rejects.toThrow("real money");
    await expect(payCheckout(ID, { api: API, fetch, ...mainnet, maxUsdc: 999n })).rejects.toThrow("the limit is 999");
    await expect(payCheckout(ID, { api: API, fetch, ...mainnet, maxUsdc: undefined, maxLamports: 10_000n })).rejects.toThrow("the limit is 0");
    expect(bodies.every((body) => !body.paymentPayload)).toBe(true);
    await expect(payCheckout(ID, { api: API, fetch: world().fetch, signer, maxLamports: 999n })).rejects.toThrow("the limit is 999");
  });

  it("sends the identical payment again after a lost answer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"], shouldAdvanceTime: true, advanceTimeDelta: 500 });
    const { fetch, bodies } = world({ onPaid: (call) => { if (call === 1) throw new TypeError("fetch failed"); if (call === 2) return new Response("", { status: 504 }); } });
    // The first request never arrives. The answer to the second is lost, after the payment settled.
    const paid = await payCheckout(ID, { api: API, fetch, signer });
    expect(paid.receipt.fields.amount).toBe(TOTAL);
    const sent = bodies.filter((body) => body.paymentPayload).map((body) => JSON.stringify(body));
    expect(sent).toHaveLength(3);
    expect(new Set(sent).size).toBe(1);
    expect(edgenet.sent).toHaveLength(1);
  });

  it.each(stuckBodies)("sends the identical payment again if cancelling the answer's body %s, and the error keeps it", async (_, answer) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"], shouldAdvanceTime: true, advanceTimeDelta: 500 });
    const once = world({ onPaid: (call) => (call === 1 ? answer({ status: 504 }) : undefined) });
    expect((await payCheckout(ID, { api: API, fetch: once.fetch, signer })).receipt.fields.amount).toBe(TOTAL);
    const sent = once.bodies.filter((body) => body.paymentPayload).map((body) => JSON.stringify(body));
    expect(sent).toHaveLength(2);
    expect(new Set(sent).size).toBe(1);
    expect(edgenet.sent).toHaveLength(1);

    const onSigned = vi.fn();
    let last: Response | undefined;
    const always = world({
      onPaid: (call) => {
        // Past the time in which it sends again.
        if (call === 2) vi.setSystemTime(Date.now() + 200_000);
        return (last = answer({ status: 504 }));
      },
    });
    const cancelled = vi.spyOn(ReadableStream.prototype, "cancel");
    const error = await failure(payCheckout(ID, { api: API, fetch: always.fetch, signer, onSigned }));
    expect(cancelled.mock.contexts).toContain(last!.body);
    cancelled.mockRestore();
    expect(error).toMatchObject({ code: "outcome_unknown", paid: "unknown" });
    expect(error.payment).toBe(onSigned.mock.calls[0]![0]);
    expect(always.bodies.filter((body) => body.paymentPayload)).toHaveLength(2);
  }, 10_000);

  describe("when the answer to the payment starts and never ends", () => {
    let stall: Awaited<ReturnType<typeof stallingServer>>;
    beforeEach(async () => {
      stall = await stallingServer();
      vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
      return () => stall.close();
    });
    /** The checkout gets the payment and settles it, but `stalls` decides how its answer goes out. */
    function stalling(stalls: (call: number) => { status?: number } | null, headers: (answer: Response) => Record<string, string> = () => ({})) {
      const shop = world();
      const sent: string[] = [];
      const fetchImpl = (async (input, init) => {
        const answer = await shop.fetch(input, init);
        if (!String(init?.body).includes("paymentPayload")) return answer;
        const how = stalls(sent.push(String(init!.body)));
        return how ? stall.answer({ ...how, headers: headers(answer) }) : answer;
      }) as typeof fetch;
      return { fetch: fetchImpl, sent };
    }

    it("sends the identical payment again after a refusal", async () => {
      const { fetch, sent } = stalling((call) => (call === 1 ? { status: 409 } : null));
      expect((await stall.wait(payCheckout(ID, { api: API, fetch, signer }))).receipt.fields.amount).toBe(TOTAL);
      expect(sent).toHaveLength(2);
      expect(new Set(sent).size).toBe(1);
      expect(edgenet.sent).toHaveLength(1);
    }, 10_000);

    it.each([[402, "outcome_unknown", 2], [409, "outcome_unknown", 2], [302, "invalid_answer", 1]])("never calls it unpaid after HTTP %i, and keeps the payment", async (status, code, times) => {
      const { fetch, sent } = stalling(() => ({ status }));
      const onSigned = vi.fn();
      const error = await stall.wait(failure(payCheckout(ID, { api: API, fetch, signer, onSigned })));
      expect(error).toMatchObject({ name: "CheckoutError", code, paid: "unknown" });
      expect(error.payment).toBe(onSigned.mock.calls[0]![0]);
      expect(sent).toHaveLength(times);
      expect(new Set(sent).size).toBe(1);
      expect(onSigned).toHaveBeenCalledTimes(1);
      expect(edgenet.sent).toHaveLength(1);
    }, 10_000);

    it("returns a purchase that the receipt proves", async () => {
      const { fetch, sent } = stalling(() => ({}), (answer) => ({ "x-pq402-receipt": answer.headers.get("x-pq402-receipt")! }));
      const paid = await stall.wait(payCheckout(ID, { api: API, fetch, signer }));
      expect(verifyCheckoutReceipt(paid, keys.mldsa65.publicKey)).toEqual({ valid: true });
      expect(paid.redirectUrl).toBeUndefined();
      expect(sent).toHaveLength(1);
    }, 10_000);

    it("waits for a slow refusal that does end", async () => {
      const { fetch, sent } = stalling(() => ({ status: 410 }));
      const error = await stall.wait(failure(payCheckout(ID, { api: API, fetch, signer })), { afterMs: 100_000, body: '"checkout_expired","charged":false}' });
      expect(error).toMatchObject({ code: "checkout_expired", status: 410, paid: "no" });
      expect(sent).toHaveLength(1);
    }, 10_000);
  });

  it("buys agent credits: the seller is the session's facilitator and this payment is its deposit", async () => {
    const { fetch, bodies } = world({ mode: "agent-credits" });
    const { credit, order, receipt } = await payCheckout(ID, { api: API, fetch, signer });
    expect(verifySessionOpen(credit!.open, { network: NETWORK_EDGENET_PQ, facilitator: seller })).toEqual({ valid: true });
    expect(credit!.open.fields).toMatchObject({ depositTransaction: receipt.fields.transaction, cap: TOTAL, sessionPublicKey: bytesToBase64(credit!.key.publicKey) });
    expect(order.creditSessionId).toBe(sessionIdOf(credit!.open.fields));
    expect(receipt.fields.order).toBe(orderDigest(order));
    expect(bodies.map((body) => Boolean(body.credit))).toEqual([false, true, false]);
  });

  it("keeps the key to credit that was paid for when the outcome is unknown", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"], shouldAdvanceTime: true, advanceTimeDelta: 500 });
    let lost = true;
    const { fetch } = world({
      mode: "agent-credits",
      onPaid: () => {
        if (!lost) return;
        // Past the time in which it sends again.
        vi.setSystemTime(Date.now() + 200_000);
        return new Response("", { status: 504 });
      },
    });
    const printed = (["log", "info", "warn", "error", "debug"] as const).map((name) => vi.spyOn(console, name));
    const onSigned = vi.fn();
    const error = await failure(payCheckout(ID, { api: API, fetch, signer, onSigned }));
    expect(error).toMatchObject({ code: "outcome_unknown", paid: "unknown", unlockKey: null });
    expect(onSigned).toHaveBeenCalledExactlyOnceWith(error.payment, undefined, error.credit);
    for (const spy of printed) { expect(spy).not.toHaveBeenCalled(); spy.mockRestore(); }

    // Loggers copy what is enumerable. The keys are read by name, also after payCheckout has set them.
    const { secretKey } = error.credit!.key;
    const unlockKey = createUnlockKey(ID);
    error.unlockKey = unlockKey;
    expect(error.unlockKey).toBe(unlockKey);
    expect(Object.keys(error).sort()).toEqual(["code", "name", "paid", "payment", "status"]);
    const depth = { depth: Infinity, maxArrayLength: Infinity, maxStringLength: Infinity };
    for (const text of [JSON.stringify(error), JSON.stringify({ ...error }), inspect(error, depth)]) {
      for (const secret of [unlockKey.seed, bytesToBase64(secretKey), JSON.stringify(secretKey).slice(1, 200), [...secretKey.slice(0, 12)].join(", "), "unlockKey", "secretKey"]) expect(text).not.toContain(secret);
    }

    // The same payment again shows that the credit was bought, and the key that was kept spends it.
    lost = false;
    const { receipt } = await sendPayment(error.payment!, { method: "POST", fetch });
    const { open, key } = error.credit!;
    expect(receipt!.fields).toMatchObject({ amount: TOTAL, transaction: open.fields.depositTransaction });
    expect(edgenet.sent).toHaveLength(1);
    expect(verifySessionOpen(open, { network: NETWORK_EDGENET_PQ, facilitator: seller })).toEqual({ valid: true });
    const spend = { network: NETWORK_EDGENET_PQ, sessionId: sessionIdOf(open.fields), facilitator: seller, endpoint: "report" } as const;
    const voucher = signSessionVoucher({ ...spend, nonce: 1, amount: "10", requestHash: sessionRequestHash("report", {}) }, key);
    expect(verifySessionVoucher(voucher, { ...spend, input: {}, publicKey: open.fields.sessionPublicKey })).toEqual({ valid: true });

    // Without onSigned too, and with a key of the buyer's own.
    lost = true;
    const creditKey = deriveMlDsa65Keypair(fill(30));
    expect((await failure(payCheckout(ID, { api: API, fetch, signer, creditKey }))).credit!.key).toBe(creditKey);
    const other = world({ onPaid: () => Response.json({ error: "nope" }, { status: 400 }) });
    expect((await failure(payCheckout(ID, { api: API, fetch: other.fetch, signer }))).credit).toBeNull();
  }, 10_000);

  it.each([
    ["another checkout's order", (terms: PaymentRequirements) => rebind(terms, { checkoutId: "pl_1111111111111111" }), "another checkout"],
    ["no order", (terms: PaymentRequirements) => { delete terms.extra!.order; delete terms.extra!.orderDigest; }, "names no order"],
    ["a changed order", (terms: PaymentRequirements) => { (terms.extra!.order as CheckoutOrder).title = "x"; }, "doesn't match its digest"],
    ["a higher price than the order", (terms: PaymentRequirements) => { terms.amount = "2000"; }, "doesn't match the payment terms"],
  ])("sends nothing for %s", async (_, change, message) => {
    const { fetch, bodies } = world({ change });
    await expect(payCheckout(ID, { api: API, fetch, signer })).rejects.toThrow(message);
    expect(bodies).toHaveLength(1);
  });

  it("refuses a payment flow that it doesn't know, also in the terms that follow the signature", async () => {
    const paymentFlow = "escrow";
    const refused = (error: CheckoutError) => {
      expect(error).toBeInstanceOf(CheckoutError);
      expect(error).toMatchObject({ code: "invalid_answer", paid: "no", payment: null });
    };
    for (const network of [NETWORK_EDGENET_PQ, NETWORK_MAINNET_BRIDGE] as const) {
      const { fetch, bodies } = world({ network, change: (terms) => void (terms.extra!.paymentFlow = paymentFlow) });
      refused(await failure(payCheckout(ID, { api: API, fetch, signer, ...mainnet })));
      expect(bodies).toHaveLength(1);
    }
    const { fetch, bodies } = world({ mode: "agent-credits", change: (terms, body) => { if (body.credit) terms.extra!.paymentFlow = paymentFlow; } });
    refused(await failure(payCheckout(ID, { api: API, fetch, signer })));
    expect(bodies.every((body) => !body.paymentPayload)).toBe(true);
    expect(edgenet.sent).toHaveLength(0);
  });

  it("sends nothing if the terms that follow the signature have no extra", async () => {
    const { fetch, bodies } = world({ mode: "agent-credits", change: (terms, body) => { if (body.credit) delete terms.extra; } });
    expect(await failure(payCheckout(ID, { api: API, fetch, signer }))).toMatchObject({ name: "CheckoutError", code: "invalid_answer", paid: "no", message: expect.stringContaining("nothing was sent") });
    expect(bodies.map((body) => Boolean(body.paymentPayload))).toEqual([false, false]);
    expect(edgenet.sent).toHaveLength(0);
  });

  it("sends nothing if the order names another credit", async () => {
    const { fetch, bodies } = world({ mode: "agent-credits", change: (terms, body) => { if (body.credit) rebind(terms, { creditSessionId: "a".repeat(64) }); } });
    await expect(payCheckout(ID, { api: API, fetch, signer })).rejects.toThrow("changed its terms");
    expect(bodies.some((body) => body.paymentPayload)).toBe(false);
  });

  it("says whether a refused payment can still have moved money", async () => {
    const answer = (body: object, status: number) => world({ onPaid: () => Response.json(body, { status }) }).fetch;
    const clear = await failure(payCheckout(ID, { api: API, fetch: answer({ error: "link_paused", message: "Paused.", charged: false }, 410), signer }));
    expect(clear).toMatchObject({ name: "CheckoutError", code: "link_paused", message: "Paused.", status: 410, paid: "no" });
    expect(clear.payment!.transaction).toMatch(/^[0-9a-f]{64}$/);
    const vague = await failure(payCheckout(ID, { api: API, fetch: answer({ error: "nope" }, 400), signer }));
    expect(vague).toMatchObject({ code: "nope", paid: "unknown" });
    const noReceipt = await failure(payCheckout(ID, { api: API, fetch: answer({ ok: true }, 200), signer }));
    expect(noReceipt).toMatchObject({ code: "invalid_receipt", paid: "unknown" });
  });

  it("goes only to the API's own site", async () => {
    const fetch = vi.fn() as unknown as typeof globalThis.fetch;
    for (const other of [`https://evil.example/pay/${ID}`, "https://pay.test/pay/", "pl_0OIl", "", "javascript:alert(1)"]) {
      await expect(payCheckout(other, { api: API, fetch })).rejects.toThrow("hat ");
    }
    await expect(payCheckout(ID, { api: "http://pay.test/api/v1", fetch })).rejects.toThrow("https");
    expect(fetch).not.toHaveBeenCalled();
  });

  function rebind(terms: PaymentRequirements, change: Partial<CheckoutOrder>) {
    const order = { ...(terms.extra!.order as CheckoutOrder), ...change };
    Object.assign(terms.extra!, { order, orderDigest: orderDigest(order) });
  }
});

describe("the seller's calls", () => {
  const input: PaymentLinkInput = {
    mode: "product", merchantName: "Example Shop", title: "Report", network: NETWORK_EDGENET_PQ, asset: "SOL", payTo: seller,
    lineItems: [{ description: "Report", quantity: 1, unitAmount: TOTAL }],
  };
  const record = (body: object, status = 201) => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url, init) => { calls.push({ url: String(url), init: init! }); return Response.json(body, { status }); }) as typeof fetch;
    return { calls, fetch: fetchImpl };
  };

  it("creates links and sessions, and sends the token only in the header", async () => {
    const token = generateMerchantToken();
    const link = record({ ok: true, link: { id: ID }, url: "u", endpoint: "e", merchantToken: token });
    expect(await createPaymentLink(input, { api: API, fetch: link.fetch })).toMatchObject({ link: { id: ID }, merchantToken: token });
    expect(new Headers(link.calls[0]!.init.headers).has("authorization")).toBe(false);
    const session = record({ ok: true, session: { id: "cs_abcdefghijkmnopq" }, url: "u", endpoint: "e" });
    await createCheckoutSession({ ...input, orderId: "A-1" }, { api: `${API}/`, fetch: session.fetch, merchantToken: token, idempotencyKey: "A-1" });
    const [{ url, init }] = session.calls as [(typeof session.calls)[0]];
    expect(url).toBe(`${API}/checkout/sessions`);
    expect(init.redirect).toBe("error");
    expect(Object.fromEntries(new Headers(init.headers))).toMatchObject({ authorization: `Bearer ${token}`, "idempotency-key": "A-1" });
    expect(JSON.parse(String(init.body))).toEqual({ ...input, orderId: "A-1" });
    expect(String(init.body)).not.toContain(token);
    await expect(createPaymentLink(input, { api: API, fetch: link.fetch, merchantToken: "wrong" })).rejects.toThrow("malformed");
  });

  it("reads a checkout, and reports refusals with their code", async () => {
    const { fetch, calls } = record({ ok: true, session: { id: "cs_abcdefghijkmnopq", status: "paid" } }, 200);
    expect(await getCheckout("cs_abcdefghijkmnopq", { api: API, fetch })).toMatchObject({ status: "paid" });
    expect(calls[0]!.url).toBe(`${API}/checkout/sessions/cs_abcdefghijkmnopq`);
    const refused = record({ ok: false, error: "order_already_paid", message: "Paid.", charged: false }, 409);
    expect(await failure(createCheckoutSession(input, { api: API, fetch: refused.fetch }))).toMatchObject({ code: "order_already_paid", status: 409, paid: "no" });
    const broken = (async () => new Response("<html>", { status: 502 })) as typeof fetch;
    expect(await failure(getCheckout(ID, { api: API, fetch: broken }))).toMatchObject({ code: "invalid_answer", status: 502 });
  });
});
