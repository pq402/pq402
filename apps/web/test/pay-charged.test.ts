import { MainnetRpc } from "@pq402xyz/sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetRateLimiters } from "../src/lib/rate-limit";
import { byThemselves, call, MAINNET, newLink, newSession, otherBuyer, payWith, resetWorld, signEdgenet, signMainnet, stubRedis, world, type Signed } from "./pay-helpers";

vi.mock("../src/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
vi.mock("@/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);

type Payment = Awaited<ReturnType<typeof signMainnet>>;
type Request = [body: unknown, headers?: Record<string, string>];
const inner = (payment: Signed) => payment.paymentPayload.payload as unknown as Record<string, unknown>;
const withInner = (payment: Signed, change: object) => ({ orderDigest: payment.orderDigest, paymentPayload: { ...payment.paymentPayload, payload: { ...inner(payment), ...change } } });
const body = ({ paymentPayload, orderDigest }: Signed) => ({ paymentPayload, orderDigest });

/** Requests that are refused before the transfer in them is checked. Each can come from a buyer whose money has already moved. */
const REFUSED: Array<[name: string, error: string, request: (payment: Payment) => Request]> = [
  ["without an authorization", "invalid_payment", (one) => [withInner(one, { authorization: null })]],
  ["with a signed transaction that can't be read", "invalid_payment", (one) => [withInner(one, { signedTransaction: "A".repeat(2_000) })]],
  ["for the wrong network", "network_mismatch", (one) => [withInner(one, { mode: "solana-edgenet-pq" })]],
  ["with a promo code", "order_digest_required", (one) => [{ ...body(one), promoCode: "TEN" }]],
  ["with a field that isn't known", "unknown_field", (one) => [{ ...body(one), tip: "1" }]],
  ["with a malformed order digest", "invalid_orderDigest", (one) => [{ ...body(one), orderDigest: "x" }]],
  ["for an order that isn't known any more", "order_expired", (one) => [{ ...body(one), orderDigest: "0".repeat(64) }]],
  ["with a changed authorization", "invalid_signature", (one) => { const auth = inner(one).authorization as { fields: object }; return [withInner(one, { authorization: { ...auth, fields: { ...auth.fields, amount: "1" } } })]; }],
];

describe.each(["memory", "Redis"])("what a refusal says about money, with %s", (kind) => {
  beforeEach(() => { resetWorld(); if (kind === "Redis") stubRedis(); });

  it.each(REFUSED)("never says that a landed transfer cost nothing: %s", async (_, error, request) => {
    const { id } = await newLink(MAINNET);
    const payment = await signMainnet(id);
    world.mainnet.land(payment.wire);
    for (const one of [payment, { ...payment, ...byThemselves(payment) }]) {
      const refused = await call("POST", `/pay/${id}`, ...request(one));
      expect(refused).toMatchObject({ ok: false, error, charged: "unknown" });
      expect(refused.message).toMatch(/don’t pay again/i);
    }
    expect(world.mainnet.sent).toEqual([]);
    // The same transfer, sent as it should be, still gets its receipt.
    expect((await payWith(id, byThemselves(payment))).status).toBe(200);
  });

  it.each(REFUSED)("still says that it cost nothing if Mainnet doesn't have the transfer: %s", async (_, error, request) => {
    const { id } = await newLink(MAINNET);
    expect(await call("POST", `/pay/${id}`, ...request(await signMainnet(id)))).toMatchObject({ ok: false, error, charged: false });
    expect(world.mainnet.sent).toEqual([]);
  });

  it("can't tell if the buyer sent the transfer and Mainnet doesn't show it yet", async () => {
    const { id } = await newLink(MAINNET);
    const payment = byThemselves(await signMainnet(id));
    expect(await call("POST", `/pay/${id}`, { ...body(payment), promoCode: "TEN" })).toMatchObject({ status: 400, charged: "unknown" });
  });

  it("can't tell if Mainnet doesn't answer, or shows the transfer before it is final", async () => {
    const { id } = await newLink(MAINNET);
    const payment = await signMainnet(id);
    world.mainnet.land(payment.wire, { level: "processed" });
    expect(await call("POST", `/pay/${id}`, { ...body(payment), promoCode: "TEN" })).toMatchObject({ status: 400, charged: "unknown" });
    world.mainnet.down = () => true;
    expect(await call("POST", `/pay/${id}`, { ...body(payment), promoCode: "TEN" })).toMatchObject({ status: 400, error: "order_digest_required", charged: "unknown" });
  });

  it("answers soon when Mainnet's clock doesn't come, without calling it free", async () => {
    const { id } = await newLink(MAINNET);
    const payment = await signMainnet(id);
    const fetchSlowly: typeof fetch = (url, init) => (String(init!.body).includes("getAccountInfo")
      ? new Promise((_, reject) => { init!.signal!.addEventListener("abort", () => reject(new Error("timeout"))); }) : world.mainnet.fetch(url, init));
    Object.assign(world.facilitator, { mainnetRpc: new MainnetRpc({ url: "https://rpc.example", fetch: fetchSlowly, timeoutMs: 100 }) });
    const started = performance.now();
    expect(await call("POST", `/pay/${id}`, { ...body(payment), promoCode: "TEN" })).toMatchObject({ status: 400, error: "order_digest_required", charged: "unknown" });
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("says that a transfer which failed on Mainnet cost nothing, whoever sent it", async () => {
    const { id } = await newLink(MAINNET);
    const payment = await signMainnet(id);
    world.mainnet.land(payment.wire, { err: { InstructionError: [0, "Custom"] } });
    for (const one of [payment, byThemselves(payment)]) expect(await call("POST", `/pay/${id}`, { ...body(one), promoCode: "TEN" })).toMatchObject({ status: 400, charged: false });
  });

  it("looks up the transaction that was really signed, whatever the payment calls it", async () => {
    const { id } = await newLink(MAINNET);
    const [paid, other] = [await signMainnet(id), await signMainnet(id, {}, { wallet: otherBuyer })];
    world.mainnet.land(paid.wire);
    expect(await call("POST", `/pay/${id}`, withInner(paid, { transaction: other.transaction }))).toMatchObject({ status: 402, error: "transaction_mismatch", charged: "unknown" });
  });

  it("doesn't call a landed transfer free because its order was paid by someone else, or is gone", async () => {
    const { id } = await newSession(MAINNET);
    const payment = await signMainnet(id);
    world.mainnet.land(payment.wire);
    const elsewhere = await newLink(MAINNET);
    expect(await payWith(elsewhere.id, payment)).toMatchObject({ ok: false, charged: "unknown" });
    for (const missing of ["cs_1111111111111111", "nothing"]) {
      expect(await payWith(missing, payment)).toMatchObject({ status: 404, error: "checkout_not_found", charged: "unknown" });
      expect(await call("GET", `/pay/${missing}`)).toMatchObject({ status: 404, error: "checkout_not_found", charged: false });
    }
  });

  it("can't tell what was in a payment that it can't read, unless the checkout takes test money", async () => {
    const [mainnet, edgenet] = [await newLink(MAINNET), await newLink()];
    const unreadable: Array<[string, Request]> = [
      ["invalid_payment", [undefined, { "payment-signature": "%%%" }]], ["invalid_payment", [{ paymentPayload: null }]], ["network_mismatch", [{ paymentPayload: { payload: {} } }]],
      ["invalid_json", ["{"]], ["body_too_large", ["x".repeat(70_000)]],
    ];
    for (const [error, request] of unreadable) {
      resetRateLimiters();
      expect(await call("POST", `/pay/${mainnet.id}`, ...request), error).toMatchObject({ error, charged: "unknown" });
      expect(await call("POST", `/pay/${edgenet.id}`, ...request), error).toMatchObject({ error, charged: false });
    }
  });

  it("can't tell if a Mainnet transfer was sent for an Edgenet checkout", async () => {
    const [mainnet, edgenet] = [await newLink(MAINNET), await newLink()];
    const payment = await signMainnet(mainnet.id);
    world.mainnet.land(payment.wire);
    expect(await payWith(edgenet.id, payment)).toMatchObject({ error: "network_mismatch", charged: "unknown" });
    expect(await payWith(mainnet.id, await signEdgenet(edgenet.id))).toMatchObject({ error: "network_mismatch", charged: false });
  });

  it("doesn't change the answer to a request without a payment", async () => {
    const { id } = await newLink(MAINNET);
    expect(await call("POST", `/pay/${id}`, { tip: "1" })).toMatchObject({ status: 400, error: "unknown_field", charged: false });
    expect(world.mainnet.sent).toEqual([]);
  });
});
