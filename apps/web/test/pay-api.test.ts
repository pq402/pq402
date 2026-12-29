import { createHash } from "node:crypto";
import {
  applySessionVoucher, base58Encode, base64ToBytes, buildBridgeTransaction, bytesToBase64, createFacilitator, customerCommitment, decodeHeaderJson, deriveMlDsa65Keypair, digestBridgeTransaction, newSessionLedger, orderDigest, orderFromTerms, sessionIdOf, sessionRequestHash, signBridgeAuthorization, signSessionOpen, signSessionVoucher,
  mainnetWalletFromSecretKey, MemoryPaymentStore, verifyCheckoutReceipt, verifyPQ402Webhook, verifySessionVoucher, verifySettlementWebhook, webhookKeyId, type CheckoutEvent, type CheckoutOrder, type FacilitatorRequest, type SignedBridgeAuthorization, type SignedDeliveryReceipt,
} from "@pq402xyz/sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { forgetBlockhash } from "../src/lib/pay-checkout";
import { payKeys } from "../src/lib/pay-store";
import { sweep } from "../src/lib/pay-settle";
import { resetRateLimiters } from "../src/lib/rate-limit";
import {
  agent, authorizationKey, bearer, buyer, byThemselves, call, edgenetId, facilitatorAddress, fastTimers, MAINNET, newLink, newSession, otherAgent, otherBuyer, partner, payWith, PRODUCT, receiptKey, refuseSend, resetWorld, send, shop, signEdgenet, signMainnet,
  stubRedis, third, world, type Answer, type FakeRedis, type Signed,
} from "./pay-helpers";

vi.mock("../src/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
vi.mock("@/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
/** Every webhook that would leave the server. */
const posted: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
let hook = { status: 200 as number | null, latencyMs: 12, problem: null as string | null };
vi.mock("../src/lib/ssrf", async (original) => ({
  ...(await original<typeof import("../src/lib/ssrf")>()),
  postPublic: async (url: string, headers: Record<string, string>, body: string) => { posted.push({ url, headers, body }); return hook; },
}));

const HOOK = "https://shop.example.com/hook";
const dashboard = (token: string, cursor = "") => call("GET", `/pay/dashboard${cursor && `?cursor=${cursor}`}`, undefined, bearer(token)) as Promise<Answer & { links: Array<Record<string, unknown>>; sessions: Array<Record<string, unknown>>; payments: Array<Record<string, unknown>>; nextCursor: string | null }>;
const status = async (id: string) => (await call("GET", id.startsWith("pl") ? `/pay/links/${id}` : `/checkout/sessions/${id}`))[id.startsWith("pl") ? "link" : "session"].status;
const genuine = (answer: Answer) => verifyCheckoutReceipt({ order: answer.order, receipt: answer.receipt }, receiptKey.publicKey);
const twoWays = [{ payTo: shop, bps: 7_000 }, { payTo: partner, bps: 3_000 }];

describe.each(["memory", "Redis"])("PQ402 Pay with %s", (kind) => {
  let redis: FakeRedis | null;
  beforeEach(() => { resetWorld(); posted.length = 0; hook = { status: 200, latencyMs: 12, problem: null }; redis = kind === "Redis" ? stubRedis() : null; });

  describe("creating", () => {
    it("makes a link, a new account and a token that is shown once", async () => {
      const answer = await call("POST", "/pay/links", { ...PRODUCT, splits: twoWays, promoCodes: [{ code: "TEN", percentBps: 1_000 }], webhookUrl: HOOK, redirectUrl: "https://shop.example.com/thanks" });
      expect(answer.status).toBe(201);
      expect(answer.merchantToken).toMatch(/^pqm_[A-Za-z0-9_-]{43}$/);
      expect(answer.link).toMatchObject({ kind: "link", status: "active", subtotal: "2000000", splits: twoWays, acceptsPromoCodes: true, redirectUrl: "https://shop.example.com/thanks", url: `https://pq402.com/pay/${answer.link.id}`, endpoint: `https://pq402.com/api/v1/pay/${answer.link.id}` });
      const shown = JSON.stringify((await call("GET", `/pay/links/${answer.link.id}`)));
      for (const secret of [answer.merchantToken!, "TEN", HOOK, createHash("sha256").update(answer.merchantToken!).digest("hex")]) expect(shown).not.toContain(secret);
      if (redis) expect(JSON.stringify([...redis.data])).not.toContain(answer.merchantToken!);
    });
    it("adds to an account with its token, and doesn't show the token again", async () => {
      const { token } = await newLink();
      const second = await call("POST", "/pay/links", { ...PRODUCT, title: "Second" }, bearer(token));
      expect([second.status, "merchantToken" in second]).toEqual([201, false]);
      expect((await dashboard(token)).links.map(({ title }) => title)).toEqual(["Second", "Two widgets"]);
      const own = `pqm_${"A".repeat(43)}`;
      expect("merchantToken" in (await call("POST", "/pay/links", PRODUCT, bearer(own)))).toBe(false);
      expect((await dashboard(own)).links).toHaveLength(1);
    });
    it("refuses a malformed token, body or address", async () => {
      expect(await call("POST", "/pay/links", PRODUCT, { authorization: "Bearer nope" })).toMatchObject({ status: 401, error: "invalid_merchant_token", charged: false });
      expect(await call("POST", "/pay/links", "{")).toMatchObject({ status: 400, error: "invalid_json" });
      expect(await call("POST", "/pay/links", "[]")).toMatchObject({ status: 400, error: "invalid_json" });
      expect(await call("POST", "/pay/links", { ...PRODUCT, description: "x".repeat(40_000) })).toMatchObject({ status: 413, error: "body_too_large" });
      expect(await call("POST", "/pay/links", { ...PRODUCT, payTo: facilitatorAddress })).toMatchObject({ status: 400, error: "invalid_payTo" });
      expect(await call("GET", "/pay/links/pl_1111111111111111")).toMatchObject({ status: 404, error: "checkout_not_found" });
      expect(await call("GET", "/pay/links/..%2Fx")).toMatchObject({ status: 404 });
    });
    it("asks the chain whether the recipients can be paid", async () => {
      world.edgenet.missingAccounts.add(partner);
      const small = { ...PRODUCT, splits: twoWays };
      expect(await call("POST", "/pay/links", small)).toMatchObject({ status: 400, error: "share_too_small" });
      expect((await call("POST", "/pay/links", { ...small, lineItems: [{ description: "x", quantity: 1, unitAmount: "2969600" }] })).status).toBe(201);
      expect((await call("POST", "/pay/links", { ...MAINNET, asset: "USDC" })).status).toBe(201);
      expect(await call("POST", "/pay/links", { ...MAINNET, asset: "USDC", payTo: mainnetWalletFromSecretKey(new Uint8Array(32).fill(99)).address })).toMatchObject({ status: 400, error: "usdc_account_missing" });
      world.mainnet.down = () => true;
      expect(await call("POST", "/pay/links", { ...MAINNET, payTo: third })).toMatchObject({ status: 503, error: "mainnet_unavailable", charged: false });
    });
    it("limits how much one visitor can create", async () => {
      const from = (ip: string) => ({ "x-forwarded-for": ip });
      for (let i = 0; i < 20; i += 1) expect((await call("POST", "/pay/links", PRODUCT, from(`2606:4700:1:2:${i + 1}::1`))).status).toBe(201);
      expect(await call("POST", "/pay/links", PRODUCT, from("2606:4700:1:2:ffff::9"))).toMatchObject({ status: 429, error: "creation_limit" });
      expect((await call("POST", "/pay/links", PRODUCT, from("2606:4700:1:3::1"))).status).toBe(201);
    });
    it("pauses and resumes a link only with its own token", async () => {
      const { id, token } = await newLink();
      const other = await newLink();
      expect(await call("POST", `/pay/links/${id}`, { status: "paused" })).toMatchObject({ status: 401, error: "merchant_token_required" });
      expect(await call("POST", `/pay/links/${id}`, { status: "paused" }, bearer(other.token))).toMatchObject({ status: 404, error: "checkout_not_found" });
      expect(await call("POST", `/pay/links/${id}`, { status: "paused" }, bearer(`pqm_${"B".repeat(43)}`))).toMatchObject({ status: 401, error: "invalid_merchant_token" });
      expect(await call("POST", `/pay/links/${id}`, { status: "active", payTo: partner }, bearer(token))).toMatchObject({ status: 400, error: "unknown_field" });
      expect((await call("POST", `/pay/links/${id}`, { status: "paused" }, bearer(token))).link.status).toBe("paused");
      expect(await call("GET", `/pay/${id}`)).toMatchObject({ status: 410, error: "link_paused", charged: false });
      await call("POST", `/pay/links/${id}`, { status: "active" }, bearer(token));
      expect((await call("GET", `/pay/${id}`)).status).toBe(402);
    });
  });

  describe("sessions", () => {
    it("repeats the first answer for the same Idempotency-Key, and refuses another body", async () => {
      const { token } = await newLink();
      const headers = { ...bearer(token), "idempotency-key": "order-1" };
      expect(await call("POST", "/checkout/sessions", PRODUCT, { "idempotency-key": "order-1" })).toMatchObject({ status: 400, error: "merchant_token_required" });
      const [a, b] = await Promise.all([call("POST", "/checkout/sessions", PRODUCT, headers), call("POST", "/checkout/sessions", PRODUCT, headers)]);
      expect([a.status, b.status, a.session.id]).toEqual([201, 201, b.session.id]);
      expect(await call("POST", "/checkout/sessions", { ...PRODUCT, title: "Another" }, headers)).toMatchObject({ status: 409, error: "idempotency_key_reused" });
      const other = await newLink();
      expect((await call("POST", "/checkout/sessions", PRODUCT, { ...bearer(other.token), "idempotency-key": "order-1" })).session.id).not.toBe(a.session.id);
      expect(await call("POST", "/checkout/sessions", PRODUCT, { ...headers, "idempotency-key": "x".repeat(129) })).toMatchObject({ status: 400, error: "invalid_idempotency_key" });
      expect((await dashboard(token)).sessions).toHaveLength(1);
    });
    it("lets an order be paid once: open is replaced, processing waits, paid is refused", async () => {
      const first = await newSession({ orderId: "A-1" });
      const again = () => call("POST", "/checkout/sessions", { ...PRODUCT, orderId: "A-1" }, bearer(first.token));
      const second = await again();
      expect([await status(first.id), await status(second.session.id)]).toEqual(["replaced", "open"]);
      expect(await call("GET", `/pay/${first.id}`)).toMatchObject({ status: 410, error: "checkout_replaced" });
      world.edgenet.onSend = () => undefined;
      fastTimers();
      const payment = await signEdgenet(second.session.id);
      expect(await payWith(second.session.id, payment)).toMatchObject({ status: 503, error: "payment_processing", charged: "unknown" });
      expect(await again()).toMatchObject({ status: 409, error: "order_processing" });
      world.edgenet.onSend = null;
      expect((await payWith(second.session.id, payment)).status).toBe(200);
      expect(await again()).toMatchObject({ status: 409, error: "order_already_paid" });
      // The same order ID of another seller is another order.
      expect((await call("POST", "/checkout/sessions", { ...PRODUCT, orderId: "A-1" })).status).toBe(201);
    });
    it("never leaves two open sessions for one order", async () => {
      const { token } = await newLink();
      const made = await Promise.all(Array.from({ length: 4 }, () => call("POST", "/checkout/sessions", { ...PRODUCT, orderId: "A-2" }, bearer(token))));
      const states = await Promise.all(made.map(({ session }) => status(session.id)));
      expect(states.sort()).toEqual(["open", "replaced", "replaced", "replaced"]);
    });
    it("shows the order ID only with the token, and commits to it without revealing it", async () => {
      const { id, token } = await newSession({ orderId: "secret-42" });
      expect(JSON.stringify(await call("GET", `/checkout/sessions/${id}`))).not.toContain("secret-42");
      expect((await call("GET", `/checkout/sessions/${id}`, undefined, bearer(token))).orderId).toBe("secret-42");
      const terms = await call("GET", `/pay/${id}`);
      const order = terms.accepts[0]!.extra!.order as CheckoutOrder;
      expect(order.customerCommitment).toMatch(/^[0-9a-f]{64}$/);
      expect(terms.accepts[0]!.extra).not.toHaveProperty("customerSalt");
      const paid = await payWith(id, await signEdgenet(id));
      expect(JSON.stringify(paid)).not.toContain("secret-42");
      const [payment] = (await dashboard(token)).payments as Array<{ orderId: string; customer: { salt: string } }>;
      expect(customerCommitment({ orderId: payment!.orderId }, payment!.customer.salt)).toBe(order.customerCommitment);
    });
    it("expires", async () => {
      const { id } = await newSession({ expiresInSeconds: 300 });
      const payment = await signEdgenet(id);
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 301_000);
      expect(await status(id)).toBe("expired");
      expect(await payWith(id, payment)).toMatchObject({ status: 410, error: "checkout_expired", charged: false });
      expect(world.edgenet.sent).toEqual([]);
      expect(await call("POST", "/checkout/sessions", { ...PRODUCT, expiresInSeconds: 299 })).toMatchObject({ status: 400, error: "invalid_expiresInSeconds" });
    });
  });

  describe("terms", () => {
    it("names the whole order, which a client can check", async () => {
      const { id } = await newLink({ splits: twoWays, promoCodes: [{ code: "TEN", percentBps: 1_000 }] });
      const response = await send("GET", `/pay/${id}`);
      const [terms] = decodeHeaderJson<Answer>(response.headers.get("payment-required")!).accepts;
      expect([response.status, response.headers.get("cache-control"), terms!.scheme, terms!.payTo, terms!.amount]).toEqual([402, "no-store", "exact-split", "extra.splits", "2000000"]);
      expect(orderFromTerms(terms!)).toBe(orderDigest(terms!.extra!.order as CheckoutOrder));
      const reduced = (await call("POST", `/pay/${id}`, { promoCode: "ten" })).accepts[0]!;
      expect([reduced.amount, (reduced.extra!.splits as Array<{ amount: string }>).map(({ amount }) => amount)]).toEqual(["1800000", ["1260000", "540000"]]);
      expect(await call("POST", `/pay/${id}`, { promoCode: "NOPE" })).toMatchObject({ status: 400, error: "promo_code_invalid" });
      expect(await call("POST", `/pay/${id}`, { promoCode: { code: "TEN" } })).toMatchObject({ status: 400, error: "promo_code_invalid" });
      expect(await call("POST", `/pay/${id}`, { amount: "1" })).toMatchObject({ status: 400, error: "unknown_field" });
    });
    it("counts wrong promo codes for each checkout and visitor", async () => {
      const { id } = await newLink({ promoCodes: [{ code: "TEN", percentBps: 1_000 }] });
      const other = await newLink({ promoCodes: [{ code: "TEN", percentBps: 1_000 }] });
      const from = (ip: string) => ({ "x-forwarded-for": ip });
      const quote = (promoCode: string | undefined, ip = "203.0.113.1", checkout = id) => call("POST", `/pay/${checkout}`, { promoCode }, from(ip));
      // Right ones and malformed ones use up nothing.
      for (let i = 0; i < 25; i += 1) expect((await quote("ten")).status).toBe(402);
      for (let i = 0; i < 5; i += 1) expect(await quote("no")).toMatchObject({ status: 400, error: "promo_code_invalid" });
      resetRateLimiters();
      const tries = await Promise.all(Array.from({ length: 30 }, (_, i) => quote(`NOPE${i}`)));
      expect([tries.filter(({ error }) => error === "promo_code_invalid").length, tries.filter(({ error }) => error === "rate_limited").length]).toEqual([20, 10]);
      // On another server too, and a right code can't be told from a wrong one.
      resetRateLimiters();
      const [right, wrong] = [await quote("TEN"), await quote("NOPE")];
      expect(right).toMatchObject({ status: 429, error: "rate_limited", charged: false, retryAfterSeconds: expect.any(Number) as number });
      expect({ ...right, retryAfterSeconds: 0 }).toEqual({ ...wrong, retryAfterSeconds: 0 });
      expect((await quote(undefined)).status).toBe(402);
      expect((await quote("TEN", "203.0.113.2")).status).toBe(402);
      expect((await quote("TEN", "203.0.113.1", other.id)).status).toBe(402);
      if (redis) for (const [key, seconds] of redis.ttl) if (key.includes(":rate:")) expect(seconds).toBe(3_600);
    });
    it("answers many right codes at the same time, until wrong ones have used up the limit", async () => {
      const { id } = await newLink({ promoCodes: [{ code: "TEN", percentBps: 1_000 }] });
      const ask = async (promoCode: string, times: number) => (await Promise.all(Array.from({ length: times }, () => call("POST", `/pay/${id}`, { promoCode })))).map(({ status }) => status);
      const all = (status: number, times: number) => Array<number>(times).fill(status);
      expect(await ask("TEN", 45)).toEqual(all(402, 45));
      resetRateLimiters();
      expect(await ask("NOPE", 19)).toEqual(all(400, 19));
      expect(await ask("TEN", 25)).toEqual(all(402, 25));
      resetRateLimiters();
      expect(await ask("NOPE", 1)).toEqual([400]);
      expect([await ask("TEN", 5), await ask("NOPE", 5)]).toEqual([all(429, 5), all(429, 5)]);
    });
    it("can't be asked many codes at once, with the right one among them", async () => {
      const { id } = await newLink({ promoCodes: [{ code: "TEN", percentBps: 1_000 }] });
      const answers = await Promise.all([...Array.from({ length: 30 }, (_, i) => `NOPE${i}`), "TEN"].map((promoCode) => call("POST", `/pay/${id}`, { promoCode })));
      expect(answers.at(-1)).toMatchObject({ status: 429, error: "rate_limited" });
    });
    it("offers nothing on Mainnet to a client that would pay before it meets the terms", async () => {
      for (const [change, error] of [[{ customerFields: { email: "required" } }, "customer_required"], [{ requireQavviCapsule: true }, "qavvi_review_required"]] as const) {
        const { id } = await newLink({ ...MAINNET, ...change });
        expect(await call("GET", `/pay/${id}`)).toMatchObject({ status: 402, error, accepts: [] });
      }
      const { id } = await newLink({ ...MAINNET, asset: "USDC" });
      expect((await call("GET", `/pay/${id}`)).accepts[0]).toMatchObject({ scheme: "exact", amount: "2000000", asset: "USDC", payTo: shop, extra: { submit: "server", decimals: 6, lastValidBlockHeight: 1_150 } });
    });
    it("leaves the header out when it would be too long, and keeps the body", async () => {
      const { id } = await newLink({ lineItems: Array.from({ length: 20 }, () => ({ description: "語".repeat(100), quantity: 1, unitAmount: "1000000" })) });
      const response = await send("GET", `/pay/${id}`);
      expect([response.status, response.headers.get("payment-required")]).toEqual([402, null]);
      expect(((await response.json()) as Answer).accepts).toHaveLength(1);
    });
  });

  describe("paying on Edgenet", () => {
    it("settles straight to the seller, and gives the same receipt again without a second payment", async () => {
      const { id, token } = await newLink({ webhookUrl: HOOK, redirectUrl: "https://shop.example.com/thanks" });
      const payment = await signEdgenet(id);
      const response = await send("POST", `/pay/${id}`, payment);
      const paid = { ...((await response.json()) as object), status: response.status } as Answer;
      expect(paid).toMatchObject({ status: 200, ok: true, repeated: false, redirectUrl: "https://shop.example.com/thanks" });
      expect(genuine(paid)).toEqual({ valid: true });
      expect(paid.receipt.fields).toMatchObject({ transaction: edgenetId(payment), payTo: shop, amount: "2000000", order: payment.orderDigest, resource: `https://pq402.com/api/v1/pay/${id}` });
      expect(decodeHeaderJson<SignedDeliveryReceipt>(response.headers.get("x-pq402-receipt")!)).toEqual(paid.receipt);
      expect(response.headers.get("x-pq402-transaction")).toBe(edgenetId(payment));
      const again = await payWith(id, payment);
      expect([again.status, again.repeated, again.id, again.receipt]).toEqual([200, true, paid.id, paid.receipt]);
      expect(world.edgenet.sent).toHaveLength(1);
      expect(await call("GET", `/pay/receipts/${paid.id}`)).toMatchObject({ status: 200, id: paid.id, order: paid.order, receipt: paid.receipt });
      expect(posted).toHaveLength(1);
      expect((await dashboard(token)).payments).toMatchObject([{ id: paid.id, duplicate: false, webhook: { status: "delivered", attempts: 1, httpStatus: 200, latencyMs: 12 } }]);
      expect(await status(id)).toBe("active");
    });
    it("gives no receipt for other terms that the same transaction was offered for before", async () => {
      const { id } = await newLink();
      const payment = await signEdgenet(id);
      // The facilitator shares its claims with the links, as on the site. Its record of the first terms can't be deleted.
      class Shared extends MemoryPaymentStore {
        private key(transaction: string) { return payKeys.claim(transaction); }
        override async claim(transaction: string, seconds: number, holder = "1") {
          if (!redis) return super.claim(transaction, seconds, holder);
          return !redis.data.has(this.key(transaction)) && Boolean(redis.data.set(this.key(transaction), holder));
        }
        override async release(transaction: string) { if (redis) redis.data.delete(this.key(transaction)); else await super.release(transaction); }
        override async claimHolder(transaction: string) { return redis ? (redis.data.get(this.key(transaction)) ?? null) : super.claimHolder(transaction); }
        override async replaceRecord(transaction: string, from: string | null, to: string | null, seconds: number) {
          if (to === null) throw new Error("offline");
          return super.replaceRecord(transaction, from, to, seconds);
        }
      }
      const store = world.payments = new Shared();
      const { keys, rpc } = world.facilitator;
      world.facilitator = createFacilitator({ keys, rpc, store, autoAirdrop: false });
      const paymentPayload = { ...payment.paymentPayload, resource: { url: "https://shop.example.com/never-bought" } };
      const first: FacilitatorRequest = { x402Version: 2, paymentPayload, paymentRequirements: paymentPayload.accepted };
      world.edgenet.onSend = () => refuseSend("insufficient lamports");
      expect(await world.facilitator.settle(first)).toMatchObject({ success: false, errorReason: "settlement_failed" });
      world.edgenet.onSend = null;
      const paid = await payWith(id, payment);
      expect(paid.status, paid.message).toBe(200);
      expect(await store.readRecord(edgenetId(payment))).toContain('"terms"');
      expect(await world.facilitator.recoverReceipt(first)).toMatchObject({ recovered: false, errorReason: "receipt_not_found" });
    });
    it("takes the request that older clients send, which names no order", async () => {
      const { id } = await newLink();
      const { paymentPayload } = await signEdgenet(id);
      expect((await call("POST", `/pay/${id}`, { paymentPayload })).status).toBe(200);
    });
    it("splits in one transaction, after the discount", async () => {
      const { id } = await newLink({ splits: twoWays, promoCodes: [{ code: "TEN", percentBps: 1_000 }], webhookUrl: HOOK });
      const paid = await payWith(id, await signEdgenet(id, { promoCode: "TEN" }));
      expect(paid.receipt.fields).toMatchObject({ amount: "1800000", payTo: shop, splits: [{ payTo: shop, bps: 7_000, amount: "1260000" }, { payTo: partner, bps: 3_000, amount: "540000" }] });
      expect(genuine(paid)).toEqual({ valid: true });
      expect(world.edgenet.sent).toHaveLength(1);
      expect(JSON.parse(posted[0]!.body)).toMatchObject({ amount: "1800000", recipient: shop, splits: paid.receipt.fields.splits });
    });
    it("keeps customer details out of everything public", async () => {
      const { id, token } = await newLink({ customerFields: { email: "required" }, webhookUrl: HOOK });
      expect(await call("POST", `/pay/${id}`, {})).toMatchObject({ status: 400, error: "customer_required" });
      const extras = { customer: { email: "buyer@example.com" } };
      const payment = await signEdgenet(id, extras);
      const { paymentPayload } = payment;
      expect(await call("POST", `/pay/${id}`, { paymentPayload })).toMatchObject({ status: 400, error: "customer_required", charged: false });
      expect(await call("POST", `/pay/${id}`, { ...payment, ...extras })).toMatchObject({ status: 400, error: "order_digest_required" });
      const paid = await payWith(id, payment);
      const order = paid.order as CheckoutOrder;
      expect(customerCommitment(extras.customer, paid.customerSalt as string)).toBe(order.customerCommitment);
      expect(JSON.stringify([paid, await call("GET", `/pay/receipts/${paid.id}`), await call("GET", `/pay/dashboard?wallet=${shop}`)])).not.toContain("buyer@");
      // The payment is public once it lands, so whoever copies it doesn't get the salt.
      expect(await payWith(id, payment)).not.toHaveProperty("customerSalt");
      expect((await dashboard(token)).payments[0]!.customer).toEqual({ email: "buyer@example.com", salt: paid.customerSalt });
      expect((JSON.parse(posted[0]!.body) as { data: { customer: unknown } }).data.customer).toEqual({ email: "buyer@example.com", salt: paid.customerSalt });
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 91 * 86_400_000);
      if (redis) expect(redis.ttl.get(payKeys.customer(paid.id))).toBe(90 * 86_400);
      else expect((await dashboard(token)).payments[0]!.customer).toBeNull();
      expect((await call("GET", `/pay/receipts/${paid.id}`)).status).toBe(200);
    });
    it("goes by the order that was priced, and only for a while", async () => {
      const { id } = await newLink({ promoCodes: [{ code: "HALF", percentBps: 5_000 }] });
      const cheap = await signEdgenet(id, { promoCode: "HALF" });
      const full = await signEdgenet(id);
      expect(await payWith(id, { ...cheap, orderDigest: full.orderDigest })).toMatchObject({ status: 402, charged: false });
      expect(await payWith(id, { ...cheap, orderDigest: "0".repeat(64) })).toMatchObject({ status: 410, error: "order_expired", charged: false });
      expect(await payWith(id, { ...cheap, orderDigest: undefined })).toMatchObject({ status: 402, charged: false });
      expect(await payWith(id, { ...full, orderDigest: cheap.orderDigest })).toMatchObject({ status: 402, error: "amount_mismatch" });
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 901_000);
      expect(await payWith(id, cheap)).toMatchObject({ status: 410, error: "order_expired", charged: false });
      expect(world.edgenet.sent).toEqual([]);
    });
    it("doesn't take a payment for one checkout as payment for another", async () => {
      const [a, b] = [await newLink(), await newLink()];
      const payment = await signEdgenet(a.id);
      const { paymentPayload } = payment;
      expect((await payWith(a.id, payment)).status).toBe(200);
      expect(await call("POST", `/pay/${b.id}`, { paymentPayload })).toMatchObject({ status: 409, error: "payment_already_used" });
      const raced = { paymentPayload: (await signEdgenet(a.id)).paymentPayload };
      const both = await Promise.all([call("POST", `/pay/${a.id}`, raced), call("POST", `/pay/${b.id}`, raced)]);
      expect(both.map((one) => one.status).sort()).toEqual([200, 409]);
    });
    it("doesn't take a payment that another route here has used, and the other way round", async () => {
      if (redis) return; // There the facilitator claims in the same store, which the test after this one covers.
      const { id } = await newLink();
      const used = await signEdgenet(id);
      await world.payments.claim(edgenetId(used), 1_000);
      expect(await payWith(id, used)).toMatchObject({ status: 409, error: "payment_already_used", charged: false });
      expect(world.edgenet.sent).toEqual([]);
      const ours = await signEdgenet(id);
      await payWith(id, ours);
      expect(await world.payments.claim(edgenetId(ours), 1_000)).toBe(false);
    });
    it("shares its claims with every other route through the store", async () => {
      if (!redis) return;
      const { id } = await newLink();
      const used = await signEdgenet(id);
      redis.data.set(`pq402:payment:${edgenetId(used)}`, "1");
      expect(await payWith(id, used)).toMatchObject({ status: 409, error: "payment_already_used", charged: false });
      const ours = await signEdgenet(id);
      await payWith(id, ours);
      expect(redis.data.get(`pq402:payment:${edgenetId(ours)}`)).toBe(`pay:${id}`);
    });
    it("refuses a payment that is on-chain without a record here, or whose blockhash has expired", async () => {
      const { id } = await newLink();
      const old = await signEdgenet(id);
      world.edgenet.land(base64ToBytes((old.paymentPayload.payload as { transaction: string }).transaction));
      expect(await payWith(id, old)).toMatchObject({ status: 409, error: "payment_already_used" });
      const late = await signEdgenet(id);
      world.edgenet.height += 151;
      expect(await payWith(id, late)).toMatchObject({ status: 409, error: "payment_expired", charged: false });
      expect(world.edgenet.sent).toEqual([]);
    });
    it("refuses malformed payments", async () => {
      const { id } = await newLink();
      const { paymentPayload } = await signEdgenet(id);
      for (const payload of [null, "x", {}, { payload: {} }, { payload: { mode: "solana-edgenet-pq" } }, { payload: { mode: "solana-edgenet-pq", transaction: "AAAA" } }, { payload: { mode: "solana-edgenet-pq", transaction: "A".repeat(13_000) } }]) {
        const refused = await call("POST", `/pay/${id}`, { paymentPayload: payload });
        expect([400, 402], JSON.stringify(payload)?.slice(0, 60)).toContain(refused.status);
        expect(refused.charged).toBe(false);
      }
      expect(world.edgenet.sent).toEqual([]);
      expect(await call("POST", `/pay/${id}`, { paymentPayload: { ...paymentPayload, payload: { ...paymentPayload.payload, mode: "solana-mainnet-bridge" } } })).toMatchObject({ status: 400, error: "network_mismatch" });
      expect(await call("POST", `/pay/${id}`, undefined, { "payment-signature": "%%%" })).toMatchObject({ status: 400, error: "invalid_payment" });
    });
  });

  describe("agent credits", () => {
    const key = deriveMlDsa65Keypair(new Uint8Array(32).fill(77));
    const offer = { mode: "agent-credits", creditLifetimeSeconds: 86_400 };
    const open = (payment: Signed, change: object = {}) => signSessionOpen({ network: "solana-edgenet-pq", facilitator: shop, depositTransaction: edgenetId(payment), cap: "2000000", expiresAt: new Date(Date.now() + 86_400_000).toISOString(), ...change }, key);
    it("sells a session that the seller's own server can honor", async () => {
      const { id, token } = await newLink({ ...offer, webhookUrl: HOOK });
      const first = await call("GET", `/pay/${id}`);
      expect(first).toMatchObject({ status: 402, error: "credit_required" });
      expect(first.accepts[0]!.extra).toMatchObject({ credit: { facilitator: shop, cap: "2000000", lifetimeSeconds: 86_400 } });
      expect(first.accepts[0]!.extra).not.toHaveProperty("order");
      const payment = await signEdgenet(id);
      expect(await payWith(id, payment)).toMatchObject({ status: 400, error: "credit_required", charged: false });
      const credit = open(payment);
      const terms = (await call("POST", `/pay/${id}`, { credit })).accepts[0]!;
      const paid = await payWith(id, { ...payment, orderDigest: terms.extra!.orderDigest as string });
      expect([paid.status, (paid.order as CheckoutOrder).creditSessionId]).toEqual([200, sessionIdOf(credit.fields)]);
      const event = JSON.parse(posted[0]!.body) as Extract<CheckoutEvent, { type: "payment.settled" }>;
      expect(event.data.credit).toEqual(credit);
      expect((await dashboard(token)).payments[0]!.credit).toEqual(credit);
      // On the seller's server.
      const { fields } = event.data.credit!;
      const call1 = { network: fields.network, sessionId: sessionIdOf(fields), facilitator: shop, nonce: 1, amount: "500", endpoint: "answer", requestHash: sessionRequestHash("answer", { q: 1 }) };
      const voucher = signSessionVoucher(call1, key);
      expect(verifySessionVoucher(voucher, { publicKey: fields.sessionPublicKey, network: fields.network, sessionId: call1.sessionId, facilitator: shop, endpoint: "answer", input: { q: 1 } })).toEqual({ valid: true });
      expect(applySessionVoucher(newSessionLedger(fields.cap, fields.expiresAt), voucher.fields, 500)).toMatchObject({ outcome: "accept", ledger: { spent: "500" } });
    });
    it("refuses a session open for something else", async () => {
      const { id } = await newLink(offer);
      const payment = await signEdgenet(id);
      for (const change of [{ cap: "2000001" }, { facilitator: partner }, { expiresAt: new Date(Date.now() + 2 * 86_400_000).toISOString() }]) expect(await call("POST", `/pay/${id}`, { credit: open(payment, change) }), JSON.stringify(change)).toMatchObject({ status: 400, error: "invalid_credit" });
      const forged = open(payment);
      expect(await call("POST", `/pay/${id}`, { credit: { ...forged, fields: { ...forged.fields, sessionPublicKey: bytesToBase64(receiptKey.publicKey) } } })).toMatchObject({ status: 400, error: "invalid_credit" });
      expect(await payWith(id, { ...payment, credit: open(payment, { depositTransaction: "0".repeat(64) }) })).toMatchObject({ status: 403, error: "credit_mismatch", charged: false });
      expect((await payWith(id, { ...payment, credit: open(payment) })).status).toBe(200);
      expect(await call("POST", `/pay/${(await newLink()).id}`, { credit: forged })).toMatchObject({ status: 400, error: "invalid_credit" });
    });
  });

  describe("crashes and races", () => {
    it("settles the same request, sent several times at once, once", async () => {
      const { id, token } = await newSession({ webhookUrl: HOOK });
      const payment = await signEdgenet(id);
      const answers = await Promise.all(Array.from({ length: 5 }, () => payWith(id, payment)));
      expect(answers.map((one) => one.status)).toEqual([200, 200, 200, 200, 200]);
      expect(new Set(answers.map((one) => one.id)).size).toBe(1);
      expect(new Set(world.edgenet.sent).size).toBe(1);
      expect((await dashboard(token)).payments).toMatchObject([{ duplicate: false }]);
      expect(posted).toHaveLength(1);
    });
    it("charges only one of two payers of a single-use session", async () => {
      const { id } = await newSession();
      const [a, b] = [await signEdgenet(id), await signEdgenet(id, {}, otherAgent)];
      const answers = await Promise.all([payWith(id, a), payWith(id, b)]);
      expect(answers.map((one) => one.status).sort()).toEqual([200, 409]);
      expect(answers.find((one) => one.status === 409)).toMatchObject({ charged: false });
      expect(new Set(world.edgenet.sent).size).toBe(1);
      expect(await status(id)).toBe("paid");
      expect(await call("GET", `/pay/${id}`)).toMatchObject({ status: 409, error: "order_already_paid" });
    });
    it("finishes a payment whose server stopped after sending it, for the payer or without them", async () => {
      if (!redis) return;
      for (const without of [false, true]) {
        const { id, token } = await newSession();
        const payment = await signEdgenet(id);
        // The write that settles it, and everything after, is lost.
        redis.fail = (command) => command[0] === "EVAL" && world.edgenet.sent.includes(edgenetId(payment));
        expect(await payWith(id, payment)).toMatchObject({ status: 503, charged: "unknown" });
        redis.fail = null;
        expect(await status(id)).toBe("processing");
        if (without) { vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000); await sweep(); vi.mocked(Date.now).mockRestore(); expect(await status(id)).toBe("paid"); }
        expect(await payWith(id, payment)).toMatchObject({ status: 200, repeated: true });
        expect((await dashboard(token)).payments).toHaveLength(1);
        expect([...redis.sets.get(payKeys.unsettled)!]).toEqual([]);
      }
      expect(world.edgenet.sent).toHaveLength(2);
    });
    it("sends the event of a payment that nobody came back for once the session is read, as /docs/webhooks says", async () => {
      if (!redis) return;
      const { id } = await newSession({ webhookUrl: HOOK });
      const payment = await signEdgenet(id);
      redis.fail = (command) => command[0] === "EVAL" && world.edgenet.sent.includes(edgenetId(payment));
      expect(await payWith(id, payment)).toMatchObject({ status: 503, charged: "unknown" });
      redis.fail = null;
      expect(posted).toEqual([]);
      const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 92 * 86_400_000); // Later than any sweep in this file, because one server sweeps once in five seconds.
      await status(id);
      clock.mockRestore();
      expect([posted.length, await status(id)]).toEqual([1, "paid"]);
    });
    it("sends a payment that was written down but not sent", async () => {
      const { id } = await newSession();
      const payment = await signEdgenet(id);
      world.edgenet.down = (method) => method === "sendTransaction";
      fastTimers();
      expect(await payWith(id, payment)).toMatchObject({ status: 503, charged: "unknown" });
      expect([await status(id), world.edgenet.sent]).toEqual(["processing", []]);
      world.edgenet.down = null;
      expect(await payWith(id, payment)).toMatchObject({ status: 200, repeated: true });
    });
    it("is safe when the store's answer is lost at any step", async () => {
      if (!redis) return;
      const steps = 12;
      for (const mode of ["fail", "late"] as const) for (let step = 0; step < steps; step += 1) {
        resetRateLimiters();
        const { id, token } = await newSession({}, { "x-forwarded-for": `192.0.2.${step + 1}` });
        const payment = await signEdgenet(id);
        resetRateLimiters();
        let seen = 0;
        redis[mode] = () => seen++ === step;
        const first = await payWith(id, payment);
        redis[mode] = null;
        if (first.status !== 200) {
          expect([first.status, first.charged], `${mode} ${step}`).toEqual([503, "unknown"]);
          expect(await payWith(id, payment), `${mode} ${step}`).toMatchObject({ status: 200 });
        }
        const { payments } = await dashboard(token);
        expect(payments, `${mode} ${step}`).toHaveLength(1);
        expect(world.edgenet.sent.filter((one) => one === edgenetId(payment)).length, `${mode} ${step}`).toBe(1);
        expect(await status(id)).toBe("paid");
      }
    }, 60_000);
    it("frees the session only when the payment can no longer land", async () => {
      const { id } = await newSession();
      const lost = await signEdgenet(id);
      world.edgenet.onSend = () => undefined;
      fastTimers();
      expect(await payWith(id, lost)).toMatchObject({ status: 503, error: "payment_processing" });
      const next = await signEdgenet(id, {}, otherAgent).catch(() => null);
      expect(next).toBeNull();
      world.edgenet.height += 161;
      // A server that lags could simply not know it yet.
      world.edgenet.lag = 1;
      expect(await call("GET", `/pay/${id}`)).toMatchObject({ status: 409, error: "payment_processing", charged: false });
      world.edgenet.lag = 0;
      world.edgenet.onSend = null;
      const second = await signEdgenet(id, {}, otherAgent);
      expect(await payWith(id, lost)).toMatchObject({ status: 402, error: "payment_expired", charged: false });
      expect((await payWith(id, second)).status).toBe(200);
    });
    it.each(["Transfer: insufficient lamports 5, need 10", "Transaction results in an account (0) with insufficient funds for rent"])("says at once that nothing was paid when the network refuses the transfer: %s", async (reason) => {
      const { id } = await newSession();
      world.edgenet.onSend = () => refuseSend(reason);
      const poor = await signEdgenet(id);
      const refused = await payWith(id, poor);
      expect(refused).toMatchObject({ status: 402, error: "insufficient_funds", charged: false });
      expect(JSON.stringify(refused)).not.toMatch(/rpc\.example|lamports 5|for rent/);
      expect(await status(id)).toBe("open");
      world.edgenet.onSend = null;
      expect(await payWith(id, poor)).toMatchObject({ status: 402, error: "insufficient_funds" });
      expect((await payWith(id, await signEdgenet(id))).status).toBe(200);
    });
    it("reports a transfer that failed on-chain", async () => {
      const { id } = await newSession();
      world.edgenet.onSend = (_, land) => { land({ err: { InstructionError: [0, "Custom"] } }); };
      expect(await payWith(id, await signEdgenet(id))).toMatchObject({ status: 402, error: "transaction_failed", charged: false });
      expect(await status(id)).toBe("open");
    });
    it("never says where the RPC server is", async () => {
      const { id } = await newLink();
      const payment = await signEdgenet(id);
      world.edgenet.down = () => true;
      for (const answer of [await call("GET", `/pay/${id}`), await payWith(id, payment)]) { expect(answer.status).toBe(503); expect(JSON.stringify(answer)).not.toContain("rpc.example"); }
    });
  });

  describe("paying on Mainnet, with a double for the network", () => {
    it("checks the signed transaction, sends it and waits until it is final", async () => {
      const { id } = await newSession(MAINNET);
      world.mainnet.onSend = (_, land) => { land({ level: world.mainnet.sent.length > 2 ? "finalized" : "confirmed" }); };
      const payment = await signMainnet(id);
      fastTimers();
      expect(await payWith(id, payment)).toMatchObject({ status: 503, error: "payment_processing", charged: "unknown", transaction: payment.transaction });
      world.mainnet.land(payment.wire);
      const paid = await payWith(id, payment);
      expect(paid).toMatchObject({ status: 200, repeated: true });
      expect(genuine(paid)).toEqual({ valid: true });
      expect(paid.receipt.fields).toMatchObject({ payer: buyer.address, payTo: shop, transaction: payment.transaction, order: payment.orderDigest, network: "solana-mainnet-bridge" });
      expect(paid.receipt.fields.authorizationHash).toBe((payment.paymentPayload.payload as { authorization: { hash: string } }).authorization.hash);
      expect(await payWith(id, payment)).toMatchObject({ status: 200, id: paid.id });
    });
    it("splits USDC and SOL", async () => {
      for (const asset of ["SOL", "USDC"]) {
        const { id } = await newLink({ ...MAINNET, asset, splits: twoWays });
        const paid = await payWith(id, await signMainnet(id));
        expect(paid.receipt.fields, asset).toMatchObject({ asset, amount: "2000000", splits: [{ amount: "1400000" }, { amount: "600000" }] });
        expect(genuine(paid)).toEqual({ valid: true });
      }
    });
    it("refuses a changed transaction or authorization before it is sent", async () => {
      const [a, b] = [await newLink(MAINNET), await newLink({ ...MAINNET, title: "Other", lineItems: [{ description: "x", quantity: 1, unitAmount: "5000000" }] })];
      const one = await signMainnet(a.id), other = await signMainnet(b.id);
      const inner = one.paymentPayload.payload as unknown as Record<string, unknown>;
      const bad = (change: object) => call("POST", `/pay/${a.id}`, { orderDigest: one.orderDigest, paymentPayload: { ...one.paymentPayload, payload: { ...inner, ...change } } });
      expect(await call("POST", `/pay/${b.id}`, { paymentPayload: one.paymentPayload })).toMatchObject({ status: 402, error: "resource_mismatch", charged: false });
      expect(await bad({ signedTransaction: bytesToBase64(other.wire) })).toMatchObject({ status: 402, charged: false });
      const broken = one.wire.slice(); broken[10]! ^= 1;
      expect(await bad({ signedTransaction: bytesToBase64(broken) })).toMatchObject({ status: 402, error: "invalid_transfer_signature" });
      expect(await bad({ transaction: other.transaction })).toMatchObject({ status: 402, error: "transaction_mismatch" });
      expect((await bad({ signedTransaction: "A".repeat(2_000) })).status).toBe(400);
      expect((await bad({ authorization: null })).status).toBe(400);
      const { authorization } = inner as { authorization: { fields: object } };
      expect(await bad({ authorization: { ...authorization, fields: { ...authorization.fields, amount: "1" } } })).toMatchObject({ status: 402, error: "invalid_signature" });
      expect(world.mainnet.sent).toEqual([]);
    });
    it("asks for the review before anything is sent", async () => {
      const { id } = await newLink({ ...MAINNET, requireQavviCapsule: true });
      expect(await payWith(id, await signMainnet(id))).toMatchObject({ status: 403, error: "qavvi_review_required", charged: false });
      expect(world.mainnet.sent).toEqual([]);
    });
    describe("with the digest of the exact transaction", () => {
      const review = ({ challenge }: { challenge: string }) => ({ evidence: { challenge } });
      type Bound = Awaited<ReturnType<typeof signMainnet>>;
      type Inner = { authorization: SignedBridgeAuthorization; transaction: string; signedTransaction: string };
      const innerOf = ({ paymentPayload }: Bound) => paymentPayload.payload as unknown as Inner;
      const withInner = (payment: Bound, change: Partial<Inner>): Bound => ({ ...payment, ...(change.signedTransaction && { wire: base64ToBytes(change.signedTransaction), transaction: change.transaction! }), paymentPayload: { ...payment.paymentPayload, payload: { ...innerOf(payment), ...change } as never } });
      /** The buyer's own wallet signs the same payment with one more instruction, a heap size. */
      const withInstruction = async (payment: Bound): Promise<Bound> => {
        const { wire } = payment, keys = wire[68]!, count = 69 + 32 * keys + 32;
        const longer = Uint8Array.from([...wire.subarray(0, count), wire[count]! + 1, ...wire.subarray(count + 1), keys - 1, 0, 5, 1, 0, 128, 0, 0]);
        const signed = await buyer.signTransaction(longer);
        return withInner(payment, { signedTransaction: bytesToBase64(signed), transaction: base58Encode(signed.subarray(1, 65)) });
      };
      /** As 0.7.0 signs it: a review, and no digest of the transaction. */
      const likeOlderSdk = async (payment: Bound): Promise<Bound> => {
        const { transactionDigest: _drop, ...fields } = innerOf(payment).authorization.fields;
        void _drop;
        const authorization = signBridgeAuthorization(fields, authorizationKey);
        const at = 69 + 32 * payment.wire[68]!;
        const signed = await buyer.signTransaction(buildBridgeTransaction({ payer: buyer.address, payTo: fields.payTo, asset: fields.asset, amount: BigInt(fields.amount), authorizationHash: authorization.hash, recentBlockhash: base58Encode(payment.wire.subarray(at, at + 32)) }));
        return withInner(payment, { authorization, signedTransaction: bytesToBase64(signed), transaction: base58Encode(signed.subarray(1, 65)) });
      };

      it("refuses a transaction with anything else in it before it is sent, and settles the authorized one", async () => {
        for (const change of [{}, { asset: "USDC" }, { asset: "USDC", splits: twoWays }]) {
          resetRateLimiters();
          const { id } = await newLink({ ...MAINNET, ...change });
          const payment = await signMainnet(id, {}, { bindTransaction: true });
          const before = world.mainnet.sent.length;
          expect(await payWith(id, await withInstruction(payment))).toMatchObject({ status: 402, error: "transaction_digest_mismatch", charged: false });
          expect(world.mainnet.sent.length).toBe(before);
          const paid = await payWith(id, payment);
          const { authorizationHash, ...digests } = digestBridgeTransaction(payment.wire);
          expect([paid.status, genuine(paid)]).toEqual([200, { valid: true }]);
          expect(paid.receipt.fields).toMatchObject({ authorizationHash, ...digests });
          expect(await payWith(id, payment)).toMatchObject({ status: 200, id: paid.id, repeated: true });
        }
      });
      it("still settles a payment without one, and its receipt has no digest", async () => {
        const { id } = await newLink(MAINNET);
        const paid = await payWith(id, await withInstruction(await signMainnet(id)));
        expect(paid.status).toBe(200);
        for (const name of ["transactionDigest", "messageSha256", "messageBlake3"]) expect(paid.receipt.fields).not.toHaveProperty(name);
      });
      it("compares the finalized bytes of a payment that the buyer sent", async () => {
        const { id } = await newLink(MAINNET);
        const payment = await signMainnet(id, {}, { bindTransaction: true });
        const other = await withInstruction(payment);
        world.mainnet.land(other.wire);
        expect(await payWith(id, byThemselves(other))).toMatchObject({ status: 402, error: "transaction_digest_mismatch", charged: "unknown" });
        world.mainnet.land(payment.wire);
        const paid = await payWith(id, byThemselves(payment));
        expect(paid.receipt.fields).toMatchObject({ transactionDigest: digestBridgeTransaction(payment.wire).transactionDigest });
      });
      it("compares the finalized bytes again after it sent the payment itself", async () => {
        const { id, token } = await newSession(MAINNET);
        const payment = await signMainnet(id, {}, { bindTransaction: true });
        const other = await withInstruction(payment);
        world.mainnet.onSend = (_, land) => { land({ wire: other.wire }); };
        expect(await payWith(id, payment)).toMatchObject({ status: 402, error: "transaction_digest_mismatch", charged: "unknown" });
        expect(await payWith(id, payment)).toMatchObject({ status: 402, error: "transaction_digest_mismatch", charged: "unknown" });
        expect((await dashboard(token)).payments).toEqual([]);
      });
      it("waits if the network doesn't give the bytes yet", async () => {
        const { id } = await newSession(MAINNET);
        const payment = await signMainnet(id, {}, { bindTransaction: true });
        world.mainnet.down = (method) => method === "getTransaction";
        fastTimers();
        expect(await payWith(id, payment)).toMatchObject({ status: 503, error: "payment_processing", charged: "unknown" });
        world.mainnet.down = null;
        expect(await payWith(id, payment)).toMatchObject({ status: 200, repeated: true });
        expect(world.mainnet.sent).toHaveLength(1);
      });
      it("is required with a review: an older SDK is told so before anything is sent", async () => {
        const { id } = await newLink({ ...MAINNET, requireQavviCapsule: true });
        const payment = await signMainnet(id, {}, { review });
        const older = await likeOlderSdk(payment);
        const refused = await payWith(id, older);
        expect(refused).toMatchObject({ status: 403, error: "transaction_digest_required", charged: false });
        expect(refused.message).toContain("0.8.0");
        expect(world.mainnet.sent).toEqual([]);
        world.mainnet.land(older.wire);
        expect(await payWith(id, byThemselves(older))).toMatchObject({ status: 403, error: "transaction_digest_required", charged: "unknown" });
        // A digest alone isn't a review.
        expect(await payWith(id, await signMainnet(id, {}, { bindTransaction: true }))).toMatchObject({ status: 403, error: "qavvi_review_required", charged: false });
        const paid = await payWith(id, payment);
        const { fields } = innerOf(payment).authorization;
        expect(paid.receipt.fields).toMatchObject({ qavviCapsuleReview: fields.qavviCapsuleReview, transactionDigest: fields.transactionDigest });
      });
      it("isn't possible for a phone, whose wallet isn't known yet", async () => {
        const { id } = await newLink(MAINNET);
        const payment = await signMainnet(id, {}, { bindTransaction: true });
        expect(await call("POST", `/pay/${id}/qr`, { orderDigest: payment.orderDigest, authorization: innerOf(payment).authorization })).toMatchObject({ status: 400, error: "invalid_authorization" });
      });
    });
    it("settles what an older client broadcast by itself, also after the link was paused", async () => {
      const { id, token } = await newLink(MAINNET);
      const payment = await signMainnet(id);
      expect(await payWith(id, byThemselves(payment))).toMatchObject({ status: 503, error: "transaction_not_finalized", charged: "unknown" });
      world.mainnet.land(payment.wire);
      await call("POST", `/pay/links/${id}`, { status: "paused" }, bearer(token));
      const paid = await payWith(id, byThemselves(payment));
      expect([paid.status, genuine(paid)]).toEqual([200, { valid: true }]);
      expect(await payWith(id, payment)).toMatchObject({ status: 200, id: paid.id, repeated: true });
      expect(world.mainnet.sent).toEqual([]);
    });
    it("records a second payment for a paid order as a duplicate, with a receipt, and tells the seller", async () => {
      const { id, token } = await newSession({ ...MAINNET, webhookUrl: HOOK, orderId: "D-1" });
      const [a, b] = [await signMainnet(id), await signMainnet(id, {}, { wallet: otherBuyer })];
      expect((await payWith(id, a)).status).toBe(200);
      expect(await payWith(id, b)).toMatchObject({ status: 409, error: "order_already_paid", charged: false });
      world.mainnet.land(b.wire);
      const second = await payWith(id, byThemselves(b));
      expect([second.status, genuine(second)]).toEqual([200, { valid: true }]);
      expect((await dashboard(token)).payments.map(({ duplicate }) => duplicate)).toEqual([true, false]);
      expect(posted.map(({ body }) => (JSON.parse(body) as { data: { duplicate: boolean } }).data.duplicate)).toEqual([false, true]);
      expect((await call("GET", `/checkout/sessions/${id}`)).session.receiptId).not.toBe(second.id);
    });
    it("doesn't count a payment for a replaced session, whose price may be an old one", async () => {
      const first = await newSession({ ...MAINNET, orderId: "R-1" });
      const payment = await signMainnet(first.id);
      const second = await call("POST", "/checkout/sessions", { ...MAINNET, orderId: "R-1" }, bearer(first.token));
      const late = await signMainnet(second.session.id);
      world.mainnet.land(payment.wire);
      const paid = await payWith(first.id, byThemselves(payment));
      expect(paid.status).toBe(200);
      expect((await call("GET", `/checkout/sessions/${second.session.id}`)).session).toMatchObject({ status: "open", receiptId: null });
      expect((await payWith(second.session.id, late)).status).toBe(200);
      expect((await dashboard(first.token)).payments.map(({ duplicate }) => duplicate)).toEqual([false, true]);
    });
    it("believes the chain when a payment that was given up lands after all", async () => {
      const { id } = await newSession(MAINNET);
      world.mainnet.onSend = () => refuseSend("insufficient funds");
      const payment = await signMainnet(id);
      expect(await payWith(id, payment)).toMatchObject({ status: 402, error: "insufficient_funds", charged: false });
      world.mainnet.land(payment.wire);
      expect((await payWith(id, payment)).status).toBe(200);
      expect(await status(id)).toBe("paid");
    });
    it("gives a receipt only to who has the authorization", async () => {
      const { id } = await newLink(MAINNET);
      const payment = await signMainnet(id);
      await payWith(id, payment);
      const { fields } = (payment.paymentPayload.payload as { authorization: { fields: Parameters<typeof signBridgeAuthorization>[0] } }).authorization;
      const forged = signBridgeAuthorization({ ...fields, nonce: "AAAA" }, authorizationKey);
      const stolen = { ...payment.paymentPayload, payload: { mode: "solana-mainnet-bridge", transaction: payment.transaction, authorization: forged } };
      const answer = await call("POST", `/pay/${id}`, { paymentPayload: stolen });
      expect([answer.status, "receipt" in answer]).toEqual([402, false]);
    });
  });

  describe("QR codes", () => {
    async function show(id: string, extras: object = {}): Promise<{ qr: string; answer: Answer; orderDigest: string }> {
      const terms = (await call("POST", `/pay/${id}`, extras)).accepts[0]!;
      const order = terms.extra!.order as CheckoutOrder;
      const authorization = signBridgeAuthorization({
        payTo: order.payTo, amount: order.total, asset: order.asset, resource: `https://pq402.com/api/v1/pay/${id}`, nonce: bytesToBase64(crypto.getRandomValues(new Uint8Array(16))), expiresAt: new Date(Date.now() + 900_000).toISOString(),
        order: terms.extra!.orderDigest as string, ...(order.splits && { splits: order.splits }),
      }, authorizationKey);
      const answer = await call("POST", `/pay/${id}/qr`, { orderDigest: terms.extra!.orderDigest, authorization });
      return { qr: answer.attemptId as string, answer, orderDigest: terms.extra!.orderDigest as string };
    }
    const state = async (qr: string) => (await call("GET", `/pay/qr/${qr}/status`)).state;
    const scan = (qr: string, wallet = buyer) => call("POST", `/pay/qr/${qr}`, { account: wallet.address }) as Promise<Answer & { transaction: string }>;
    const confirm = async (transaction: string, wallet = buyer) => world.mainnet.land(await wallet.signTransaction(base64ToBytes(transaction)));

    it("hands a phone the transaction, finds the payment and settles it", async () => {
      const { id, token } = await newSession({ ...MAINNET, splits: twoWays, customerFields: { email: "required" } });
      const { qr, answer } = await show(id, { customer: { email: "buyer@example.com" } });
      expect(answer).toMatchObject({ status: 201, ok: true, url: `solana:${encodeURIComponent(`https://pq402.com/api/v1/pay/qr/${qr}`)}` });
      expect(await call("GET", `/pay/qr/${qr}`)).toMatchObject({ label: "Example Shop", icon: expect.stringMatching(/^https:/) as string });
      expect([await state(qr), await status(id)]).toEqual(["waiting", "open"]);
      const { transaction, message } = await scan(qr);
      expect(message).toBe("Example Shop: Two widgets");
      expect([await state(qr), await status(id)]).toEqual(["waiting", "processing"]);
      expect((await scan(qr)).transaction).toBe(transaction);
      expect(await scan(qr, otherBuyer)).toMatchObject({ status: 409, error: "qr_in_use" });
      const signature = await confirm(transaction);
      const done = await call("GET", `/pay/qr/${qr}/status`);
      expect([done.state, await status(id)]).toEqual(["paid", "paid"]);
      const receipt = await call("GET", `/pay/receipts/${String(done.receiptId)}`);
      expect(genuine(receipt)).toEqual({ valid: true });
      expect(receipt.receipt.fields).toMatchObject({ transaction: signature, payer: buyer.address, splits: [{ amount: "1400000" }, { amount: "600000" }] });
      expect((await dashboard(token)).payments[0]).toMatchObject({ transaction: signature, customer: { email: "buyer@example.com" } });
      expect(await call("GET", `/pay/qr/${qr}/status`)).toMatchObject({ state: "paid", receiptId: done.receiptId });
      expect(await scan(qr)).toMatchObject({ status: 409, error: "order_already_paid" });
    });
    it("isn't fooled by another transaction with the same reference", async () => {
      const [a, b] = [await newLink(MAINNET), await newLink(MAINNET)];
      const [one, two] = [await show(a.id), await show(b.id)];
      const mine = await scan(one.qr);
      const theirs = await scan(two.qr);
      const stolen = await confirm(theirs.transaction);
      // It is listed under the first code's reference too.
      const listed = world.mainnet.fetch;
      world.facilitator.mainnetRpc!.call = (async (method: string, params: unknown[]) => (method === "getSignaturesForAddress" ? [{ signature: stolen, err: null, confirmationStatus: "finalized", blockTime: 0 }] : ((await (await listed("", { body: JSON.stringify({ method, params }) })).json()) as { result: unknown }).result)) as never;
      expect(await state(one.qr)).toBe("waiting");
      expect(mine.transaction).not.toBe(theirs.transaction);
    });
    it("holds a session longer than the blockhash, then frees it, and still settles a late payment", async () => {
      const { id, token } = await newSession(MAINNET);
      const { qr } = await show(id);
      const { transaction } = await scan(qr);
      world.mainnet.height += 200;
      forgetBlockhash();
      expect([await state(qr), await status(id)]).toEqual(["waiting", "processing"]);
      expect((await scan(qr)).transaction).not.toBe(transaction);
      world.mainnet.height += 500;
      forgetBlockhash();
      expect((await call("GET", `/pay/${id}`)).status).toBe(402);
      expect(await status(id)).toBe("open");
      const paid = await payWith(id, await signMainnet(id, {}, { wallet: otherBuyer }));
      expect(paid.status).toBe(200);
      // A wallet that replaced the blockhash and confirmed very late.
      await confirm(transaction);
      expect(await state(qr)).toBe("paid");
      expect((await dashboard(token)).payments.map(({ duplicate }) => duplicate)).toEqual([true, false]);
    });
    it.each([["a link", newLink], ["a session", newSession]])("records a second transaction of the same code on %s as a duplicate", async (_, make) => {
      const { id, token } = await make({ ...MAINNET, webhookUrl: HOOK });
      const { qr } = await show(id);
      const first = await scan(qr);
      world.mainnet.height += 200;
      forgetBlockhash();
      const second = await scan(qr);
      const signatures = [await confirm(first.transaction)];
      const paid = await call("GET", `/pay/qr/${qr}/status`);
      expect(paid.state).toBe("paid");
      signatures.unshift(await confirm(second.transaction));
      const start = Date.now();
      const clock = vi.spyOn(Date, "now");
      for (const minutes of [11, 60]) { clock.mockReturnValue(start + minutes * 60_000); await sweep(); }
      expect((await dashboard(token)).payments).toMatchObject([{ duplicate: true, transaction: signatures[0] }, { duplicate: false, transaction: signatures[1] }]);
      expect(posted).toHaveLength(2);
      expect((await call("GET", `/pay/qr/${qr}/status`)).receiptId).toBe(paid.receiptId);
    });
    it("settles for a buyer who closed the page", async () => {
      const { id } = await newSession(MAINNET);
      const { qr } = await show(id);
      await confirm((await scan(qr)).transaction);
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
      await sweep();
      expect(await status(id)).toBe("paid");
    });
    it("says when the transfer failed, and gives a new one", async () => {
      const { id } = await newSession(MAINNET);
      const { qr } = await show(id);
      const { transaction } = await scan(qr);
      world.mainnet.land(await buyer.signTransaction(base64ToBytes(transaction)), { err: { InstructionError: [2, "Custom"] } });
      expect([await state(qr), await status(id)]).toEqual(["failed", "open"]);
      expect((await scan(qr, otherBuyer)).status).toBe(200);
    });
    it("refuses what it can't do", async () => {
      const edgenet = await newLink();
      expect(await call("POST", `/pay/${edgenet.id}/qr`, {})).toMatchObject({ status: 400, error: "qr_not_available" });
      const review = await newLink({ ...MAINNET, requireQavviCapsule: true });
      expect(await call("POST", `/pay/${review.id}/qr`, {})).toMatchObject({ status: 400, error: "qr_not_available" });
      const { id } = await newSession({ ...MAINNET, expiresInSeconds: 300 });
      expect(await call("POST", `/pay/${id}/qr`, { orderDigest: "0".repeat(64), authorization: { fields: {} } })).toMatchObject({ status: 410, error: "order_expired" });
      const { qr } = await show(id);
      expect(await call("POST", `/pay/qr/${qr}`, { account: shop })).toMatchObject({ status: 400, error: "invalid_account" });
      expect(await call("POST", `/pay/qr/${qr}`, { account: "x" })).toMatchObject({ status: 400, error: "invalid_account" });
      expect(await call("GET", "/pay/qr/qa_1111111111111111/status")).toMatchObject({ status: 404, error: "qr_not_found" });
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 301_000);
      expect(await scan(qr)).toMatchObject({ status: 410, error: "qr_expired" });
      expect(await state(qr)).toBe("expired");
    });
  });

  describe("webhooks", () => {
    const verify = ({ body, headers }: { body: string; headers: Record<string, string> }) => verifySettlementWebhook({ body, headers, publicKey: receiptKey.publicKey });
    it("signs the event with the receipt key, and keeps the event ID when it is sent again", async () => {
      const { id, token } = await newSession({ webhookUrl: HOOK, orderId: "W-1" });
      hook = { status: 500, latencyMs: 40, problem: "http_status" };
      const paid = await payWith(id, await signEdgenet(id));
      expect(paid.status).toBe(200);
      const [failed] = (await dashboard(token)).payments as Array<{ id: string; webhook: { eventId: string } }>;
      expect(failed!.webhook).toMatchObject({ status: "failed", httpStatus: 500, attempts: 1, problem: "http_status" });
      hook = { status: 204, latencyMs: 9, problem: null };
      expect(await call("POST", "/pay/webhooks/retry", { paymentId: paid.id }, bearer(token))).toMatchObject({ ok: true, webhook: { status: "delivered", attempts: 2, httpStatus: 204, eventId: failed!.webhook.eventId } });
      expect(posted).toHaveLength(2);
      for (const one of posted) {
        expect(await verify(one)).toMatchObject({ valid: true, eventId: failed!.webhook.eventId });
        const event = JSON.parse(one.body) as Extract<CheckoutEvent, { type: "payment.settled" }>;
        expect(event).toMatchObject({ id: failed!.webhook.eventId, type: "payment.settled", data: { checkoutId: id, orderId: "W-1", duplicate: false, credit: null } });
        expect(verifyCheckoutReceipt(event.data, receiptKey.publicKey)).toEqual({ valid: true });
      }
      expect(posted[0]!.body).toBe(posted[1]!.body);
      const { body, headers } = posted[0]!;
      const portable = (rawBody: string) => verifyPQ402Webhook({ rawBody, signature: headers["X-PQ402-Signature"], timestamp: headers["X-PQ402-Timestamp"], publicKey: receiptKey.publicKey });
      expect(await portable(body)).toMatchObject({ valid: true, eventId: failed!.webhook.eventId });
      expect(await portable(body.replace("W-1", "W-2"))).toEqual({ valid: false, reason: "invalid_signature" });
      expect(headers).toMatchObject({ "X-PQ402-Key-Id": webhookKeyId(receiptKey.publicKey), "X-PQ402-Timestamp": headers["PQ402-WEBHOOK-TIMESTAMP"] });
      const event = JSON.parse(body) as Extract<CheckoutEvent, { type: "payment.settled" }>;
      const { fields } = event.data.receipt;
      expect(event).toMatchObject({
        eventId: event.id, checkoutId: id, network: event.data.order.network, txId: fields.transaction, amount: fields.amount, asset: fields.asset, payer: fields.payer, recipient: shop, receipt: event.data.receipt, timestamp: event.createdAt,
      });
      for (const name of ["splits", "qavviVerdict"]) expect(event).not.toHaveProperty(name);
      expect(await verify({ ...posted[0]!, body: posted[0]!.body.replace("W-1", "W-2") })).toEqual({ valid: false, reason: "invalid_signature" });
    });
    it("sends a test, and only for the seller's own checkout", async () => {
      const { id, token } = await newLink({ webhookUrl: HOOK });
      const other = await newLink();
      const answer = await call("POST", "/pay/webhooks/test", { checkoutId: id }, bearer(token));
      expect(answer).toMatchObject({ ok: true, httpStatus: 200, latencyMs: 12, problem: null });
      const request = answer.request as { url: string; headers: Record<string, string>; body: string };
      expect([request.url, await verify(request)]).toEqual([HOOK, { valid: true, eventId: answer.eventId, timestamp: expect.any(Number) as number }]);
      expect(await call("POST", "/pay/webhooks/test", { checkoutId: id }, bearer(other.token))).toMatchObject({ status: 404 });
      expect(await call("POST", "/pay/webhooks/test", { checkoutId: other.id }, bearer(other.token))).toMatchObject({ status: 409, error: "webhook_not_configured" });
      const paid = await payWith(id, await signEdgenet(id));
      expect(await call("POST", "/pay/webhooks/retry", { paymentId: paid.id }, bearer(other.token))).toMatchObject({ status: 404, error: "payment_not_found" });
      expect(await call("POST", "/pay/webhooks/retry", { paymentId: paid.id })).toMatchObject({ status: 401 });
    });
  });

  describe("dashboard", () => {
    it("shows by wallet only what is public, whatever was sold", async () => {
      const secrets = { invoiceNumber: "INV-SECRET", title: "Private invoice", orderId: "ORDER-SECRET", webhookUrl: "https://hook-secret.example.com/", customerFields: { reference: "required" }, lineItems: [{ description: "LINE-SECRET", quantity: 1, unitAmount: "3000000" }] };
      const invoice = await newSession({ ...secrets, mode: "invoice" });
      const paid = await payWith(invoice.id, await signEdgenet(invoice.id, { customer: { reference: "REF-SECRET" } }));
      const { orderId: _drop, ...onLink } = secrets; void _drop;
      const hidden = await newLink({ ...onLink, mode: "invoice" }, bearer(invoice.token));
      const shown = await newLink({ title: "Public product" }, bearer(invoice.token));
      const view = await call("GET", `/pay/dashboard?wallet=${shop}`);
      expect(Object.keys(view).sort()).toEqual(["links", "nextCursor", "ok", "payments", "status", "view"]);
      expect(view.links).toEqual([{ id: shown.id, title: "Public product", mode: "product", status: "active", asset: "SOL", network: "solana-edgenet-pq", subtotal: "2000000" }]);
      expect(view.payments).toEqual([{ amount: "3000000", asset: "SOL", network: "solana-edgenet-pq", payer: paid.receipt.fields.payer, transaction: paid.receipt.fields.transaction, settledAt: paid.receipt.fields.settledAt }]);
      expect(JSON.stringify(view)).not.toMatch(/SECRET|Private|hook-secret/);
      for (const id of [invoice.id, hidden.id, paid.id, invoice.token]) expect(JSON.stringify(view)).not.toContain(id);
      expect(await call("GET", "/pay/dashboard?wallet=nope")).toMatchObject({ status: 400, error: "invalid_wallet" });
      expect(await call("GET", "/pay/dashboard")).toMatchObject({ status: 401, error: "merchant_token_required" });
      expect(await call("GET", "/pay/dashboard", undefined, bearer(`pqm_${"C".repeat(43)}`))).toMatchObject({ status: 401, error: "invalid_merchant_token" });
    });
    it("goes through long lists without gaps or repeats", async () => {
      const { token } = await newLink({ title: "0" });
      let now = Date.now();
      vi.spyOn(Date, "now").mockImplementation(() => (now += 1));
      for (let i = 1; i < 30; i += 1) await newLink({ title: String(i) }, bearer(token));
      const first = await dashboard(token);
      expect(first.links).toHaveLength(25);
      const second = await dashboard(token, first.nextCursor!);
      expect(second.nextCursor).toBeNull();
      expect([...first.links, ...second.links].map(({ title }) => Number(title))).toEqual(Array.from({ length: 30 }, (_, i) => 29 - i));
      expect(await call("GET", "/pay/dashboard?cursor=x", undefined, bearer(token))).toMatchObject({ status: 400, error: "invalid_cursor" });
    });
    it("counts payments for each link", async () => {
      const { id, token } = await newLink();
      await payWith(id, await signEdgenet(id));
      await payWith(id, await signEdgenet(id, {}, otherAgent));
      expect((await dashboard(token)).links).toMatchObject([{ id, paidCount: 2, webhook: false }]);
    });
  });

  it("keeps what is paid for good, and lets the rest go", async () => {
    if (!redis) return;
    const unpaid = await newLink(), link = await newLink();
    expect(redis.ttl.get(payKeys.checkout(unpaid.id))).toBe(365 * 86_400);
    const paid = await payWith(link.id, await signEdgenet(link.id));
    const account = createHash("sha256").update(link.token).digest("hex");
    for (const key of [payKeys.checkout(link.id), payKeys.receipt(paid.id), payKeys.payment(paid.id), payKeys.account(account), payKeys.attempt(paid.receipt.fields.transaction)]) expect([key, redis.ttl.get(key)]).toEqual([key, null]);
    await call("GET", `/pay/${link.id}`);
    expect(redis.ttl.get(payKeys.checkout(link.id))).toBeNull();
    const session = await newSession();
    expect(redis.ttl.get(payKeys.checkout(session.id))).toBe(30 * 86_400);
    expect([...redis.data.keys()].every((key) => key.startsWith("pq402:pay:") || key.startsWith("pq402:payment:"))).toBe(true);
  });
});

describe("without a store on the hosted site", () => {
  it("does nothing at all", async () => {
    resetWorld();
    const { id } = await newLink();
    const payment = await signEdgenet(id);
    vi.stubEnv("VERCEL", "1");
    expect(await call("POST", "/pay/links", PRODUCT)).toMatchObject({ status: 503, error: "pay_store_unavailable", charged: false });
    expect(await payWith(id, payment)).toMatchObject({ status: 503, error: "pay_store_unavailable" });
    expect(await call("GET", `/pay/dashboard?wallet=${shop}`)).toMatchObject({ status: 503 });
    expect(world.edgenet.sent).toEqual([]);
    void agent;
  });
});
