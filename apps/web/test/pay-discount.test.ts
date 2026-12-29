import { base58Decode, base64ToBytes, bytesToBase64, createPaymentPayload, customerCommitment, EdgenetRpc, orderDigest, prepareBridgePayment, signBridgeAuthorization, type CheckoutOrder, type PaymentRequired } from "@pq402xyz/sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { forgetBlockhash } from "../src/lib/pay-checkout";
import { sweep } from "../src/lib/pay-settle";
import { ANY, commit, payKeys, read } from "../src/lib/pay-store";
import { resetRateLimiters } from "../src/lib/rate-limit";
import { agent, authorizationKey, bearer, buyer, byThemselves, call, MAINNET, newLink, newSession, ORIGIN, otherAgent, otherBuyer, payWith, receiptKey, resetWorld, signEdgenet, signMainnet, stubRedis, world, type Answer, type Signed } from "./pay-helpers";

vi.mock("../src/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
vi.mock("@/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);

const HALF = { promoCodes: [{ code: "VIP", percentBps: 5_000 }] };
const code = { promoCode: "VIP" };
const terms = (id: string, extras: object = {}) => call("POST", `/pay/${id}`, extras);
const orderOf = (answer: Answer) => answer.accepts[0]!.extra!.order as CheckoutOrder;
/** The order at half price, as far as anyone can write it down from the public terms. */
const guess = (order: CheckoutOrder): CheckoutOrder => ({ ...order, discount: "1000000", total: "1000000" });
/** The public terms, changed to name another order. */
function naming(answer: Answer, order: CheckoutOrder): PaymentRequired {
  const [offer] = answer.accepts;
  return { ...answer, accepts: [{ ...offer!, amount: order.total, extra: { ...offer!.extra, order, orderDigest: orderDigest(order) } }] } as unknown as PaymentRequired;
}
/** A payment for an order that this buyer didn't price, signed with a wallet of their own. */
async function payFor(id: string, order: CheckoutOrder, mainnet: boolean, other = true): Promise<Signed & { wire?: Uint8Array }> {
  const required = naming(await terms(id), order);
  if (!mainnet) return { orderDigest: orderDigest(order), paymentPayload: await createPaymentPayload({ required, requirements: required.accepts[0]!, keys: { agent: other ? otherAgent : agent } }) };
  const fetch = (async () => Response.json({ receiptPublicKey: bytesToBase64(receiptKey.publicKey), modes: [MAINNET.network], replayProtection: { ready: true } })) as typeof globalThis.fetch;
  const payment = await prepareBridgePayment(`${ORIGIN}/api/v1/pay/${id}`, Response.json(required, { status: 402 }), { wallet: other ? otherBuyer : buyer, authorizationKey, maxLamports: 10n ** 12n, fetch });
  return { orderDigest: orderDigest(order), paymentPayload: payment.payload, wire: payment.signedTransaction };
}
function qrFor(id: string, order: CheckoutOrder) {
  const authorization = signBridgeAuthorization({
    payTo: order.payTo, amount: order.total, asset: order.asset, resource: `${ORIGIN}/api/v1/pay/${id}`, nonce: bytesToBase64(crypto.getRandomValues(new Uint8Array(16))), expiresAt: new Date(Date.now() + 900_000).toISOString(), order: orderDigest(order),
  }, authorizationKey);
  return call("POST", `/pay/${id}/qr`, { orderDigest: orderDigest(order), authorization });
}
const payments = async (token: string) => ((await call("GET", "/pay/dashboard", undefined, bearer(token))) as unknown as { payments: Array<{ duplicate: boolean }> }).payments;
const EXPIRED = { status: 410, error: "order_expired" };

describe.each(["memory", "Redis"])("discounted orders with %s", (kind) => {
  beforeEach(() => { resetWorld(); if (kind === "Redis") stubRedis(); });
  const makers = [["a link", newLink, {}], ["a session", newSession, {}], ["a session with an order ID", newSession, { orderId: "A-1" }]] as const;

  describe.each(makers)("of %s", (_, make, more) => {
    it.each([["Edgenet", {}, false], ["Mainnet", MAINNET, true]] as const)("can't be named by a buyer who didn't price them on %s", async (_name, network, mainnet) => {
      const { id } = await make({ ...HALF, ...network, ...more });
      const open = orderOf(await terms(id));
      const priced = await terms(id, code);
      expect(priced.status).toBe(402);
      expect(await payWith(id, await payFor(id, guess(open), mainnet))).toMatchObject({ ...EXPIRED, charged: false });
      if (mainnet) expect(await qrFor(id, guess(open))).toMatchObject(EXPIRED);
      expect(orderDigest(orderOf(priced))).not.toBe(orderDigest(guess(open)));
    });
  });

  it.each([["Edgenet", {}, false], ["Mainnet", MAINNET, true]] as const)("can't be taken from a public receipt by another wallet on %s", async (_, network, mainnet) => {
    const { id, token } = await newLink({ ...HALF, ...network });
    const paid = await payWith(id, mainnet ? await signMainnet(id, code) : await signEdgenet(id, code));
    expect(paid.status, paid.message).toBe(200);
    const { order } = (await call("GET", `/pay/receipts/${paid.receipt.hash}`)) as unknown as { order: CheckoutOrder };
    expect(order.discount).toBe("1000000");
    expect(await payWith(id, await payFor(id, order, mainnet))).toMatchObject({ ...EXPIRED, charged: false });
    if (mainnet) {
      expect(await qrFor(id, order)).toMatchObject(EXPIRED);
      const sent = await payFor(id, order, true);
      world.mainnet.land(sent.wire!);
      // The money has moved, so it gets a receipt, and the seller sees that nothing is owed for it.
      expect((await payWith(id, byThemselves(sent))).status).toBe(200);
      expect((await payments(token)).map(({ duplicate }) => duplicate)).toEqual([true, false]);
    }
    // The wallet that has paid it had the code. The same goes for anyone who asks for terms with it.
    expect((await payWith(id, await payFor(id, order, mainnet, false))).status).toBe(200);
    expect((await payWith(id, mainnet ? await signMainnet(id, code, { wallet: otherBuyer }) : await signEdgenet(id, code, otherAgent))).status).toBe(200);
  });
  it.each([["succeeded", null], ["failed", { InstructionError: [2, "Custom"] }]])("can't be taken by copying the transfer of a QR code that %s", async (_, err) => {
    const { id, token } = await newLink({ ...HALF, ...MAINNET });
    const order = orderOf(await terms(id, code));
    const { attemptId } = await qrFor(id, order);
    const { transaction } = await call("POST", `/pay/qr/${String(attemptId)}`, { account: buyer.address });
    const unsigned = base64ToBytes(transaction as string);
    world.mainnet.land(await buyer.signTransaction(unsigned), { err });
    if (!err) expect((await call("GET", `/pay/qr/${String(attemptId)}/status`)).state).toBe("paid");
    // The memo and the reference are public. The payer is the first account of the message.
    const copy = unsigned.slice();
    copy.set(base58Decode(otherBuyer.address), 69);
    world.mainnet.land(await otherBuyer.signTransaction(copy));
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 11 * 60_000);
    await (err ? call("GET", `/pay/qr/${String(attemptId)}/status`) : sweep());
    expect((await payments(token)).map(({ duplicate }) => duplicate)).toEqual(err ? [false] : [true, false]);
    clock.mockReturnValue(now + 60_000);
    for (const other of [true, false]) expect(await payWith(id, await payFor(id, order, true, other))).toMatchObject({ ...EXPIRED, charged: false });
  });
  it.each([["as orders are now", true], ["priced by an older version", false]])("don't charge a second phone once they are paid: %s", async (_, salted) => {
    const { id } = await newLink({ ...HALF, ...MAINNET });
    let order = orderOf(await terms(id, code));
    if (!salted) {
      order = guess(orderOf(await terms(id)));
      await commit([{ key: payKeys.order(orderDigest(order)), from: ANY, to: JSON.stringify({ checkoutId: id, order, customer: null, credit: null, pricedAt: new Date().toISOString() }), ttl: 3_600 }]);
    }
    const [fresh, handed, paying] = [await qrFor(id, order), await qrFor(id, order), await qrFor(id, order)].map(({ attemptId }) => String(attemptId)) as [string, string, string];
    const scan = (qr: string, wallet: string) => call("POST", `/pay/qr/${qr}`, { account: wallet });
    expect((await scan(handed, otherBuyer.address)).status).toBe(200);
    world.mainnet.land(await buyer.signTransaction(base64ToBytes((await scan(paying, buyer.address)).transaction as string)));
    expect((await call("GET", `/pay/qr/${paying}/status`)).state).toBe("paid");
    for (const qr of [fresh, handed]) {
      const refused = await scan(qr, otherBuyer.address);
      expect(refused).toMatchObject({ status: 409, error: "order_already_paid" });
      expect(refused).not.toHaveProperty("transaction");
    }
  });
  it.each([["with the discount", code], ["at the full price", {}]])("hand out no transaction if the first payment settles between the check and the write: %s", async (_, extras) => {
    const { id, token } = await newLink({ ...HALF, ...MAINNET });
    const order = orderOf(await terms(id, extras));
    const [first, second] = [String((await qrFor(id, order)).attemptId), String((await qrFor(id, order)).attemptId)];
    const { transaction } = await call("POST", `/pay/qr/${first}`, { account: buyer.address });
    world.mainnet.land(await buyer.signTransaction(base64ToBytes(transaction as string)));
    // The second phone's request asks for a blockhash after it has checked that nobody has paid, and before it writes.
    forgetBlockhash();
    const { getLatestBlockhash } = EdgenetRpc.prototype;
    let settled = 0;
    const between = vi.spyOn(EdgenetRpc.prototype, "getLatestBlockhash").mockImplementation(async function (this: EdgenetRpc) {
      if (settled++ === 0) expect((await call("GET", `/pay/qr/${first}/status`)).state).toBe("paid");
      return getLatestBlockhash.call(this);
    });
    const answer = await call("POST", `/pay/qr/${second}`, { account: otherBuyer.address });
    between.mockRestore();
    expect(settled).toBeGreaterThan(0);
    if (order.discount === "0") expect(answer.status).toBe(200);
    else {
      expect(answer).toMatchObject({ status: 409, error: "order_already_paid" });
      expect(answer).not.toHaveProperty("transaction");
    }
    expect((await payments(token)).map(({ duplicate }) => duplicate)).toEqual([false]);
  });
  it("gives the same receipt again to the identical request", async () => {
    const { id } = await newLink(HALF);
    const payment = await signEdgenet(id, code);
    const [first, again] = [await payWith(id, payment), await payWith(id, payment)];
    expect([first.status, again.status, again.repeated, again.receipt.hash]).toEqual([200, 200, true, first.receipt.hash]);
  });
  it("are new each time, and open with the salt that the buyer and the seller get", async () => {
    const { id, token } = await newLink(HALF);
    const [one, two] = [await terms(id, code), await terms(id, code)];
    expect(orderDigest(orderOf(one))).not.toBe(orderDigest(orderOf(two)));
    const salt = one.accepts[0]!.extra!.customerSalt as string;
    expect(customerCommitment({}, salt)).toBe(orderOf(one).customerCommitment);
    const paid = await payWith(id, await signEdgenet(id, code));
    const { payments } = (await call("GET", "/pay/dashboard", undefined, bearer(token))) as unknown as { payments: Array<{ customer: { salt: string } }> };
    expect(customerCommitment({}, payments[0]!.customer.salt)).toBe((paid.order as CheckoutOrder).customerCommitment);
  });
  it("still hide the seller's order ID, and the seller can open it", async () => {
    const { id, token } = await newSession({ ...HALF, orderId: "A-1" });
    expect((await terms(id, code)).accepts[0]!.extra).not.toHaveProperty("customerSalt");
    const paid = await payWith(id, await signEdgenet(id, code));
    expect(paid).not.toHaveProperty("customerSalt");
    const { payments } = (await call("GET", "/pay/dashboard", undefined, bearer(token))) as unknown as { payments: Array<{ customer: { salt: string } }> };
    expect(customerCommitment({ orderId: "A-1" }, payments[0]!.customer.salt)).toBe((paid.order as CheckoutOrder).customerCommitment);
  });
  it("can still be paid if they were priced by an older version", async () => {
    const { id } = await newLink(HALF);
    const order = guess(orderOf(await terms(id)));
    const stored = JSON.stringify({ checkoutId: id, order, customer: null, credit: null, pricedAt: new Date().toISOString() });
    await commit([{ key: payKeys.order(orderDigest(order)), from: ANY, to: stored, ttl: 3_600 }]);
    expect((await payWith(id, await payFor(id, order, false))).status).toBe(200);
    expect((await payWith(id, await payFor(id, order, false, false)))).toMatchObject(EXPIRED);
    expect((await read([payKeys.order(orderDigest(order))]))[0]).toBe(stored);
  });
  it("leave orders at the full price as they were", async () => {
    const { id } = await newLink(HALF);
    const [one, two] = [await terms(id), await terms(id)];
    expect(orderOf(one)).toEqual(orderOf(two));
    expect(orderOf(one).customerCommitment).toBeNull();
    resetRateLimiters();
    for (const by of [agent, otherAgent]) expect((await payWith(id, await signEdgenet(id, {}, by))).status).toBe(200);
  });
});
