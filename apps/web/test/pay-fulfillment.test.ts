import { randomBytes } from "node:crypto";
import {
  base64ToBytes, bytesToBase64, createUnlockKey, getFulfillment, payCheckout, signBridgeAuthorization, signDeliveryReceipt, unlockFulfillment, unlockKeyPair, verifyCheckoutReceipt,
  type CheckoutOrder, type SignedDeliveryReceipt, type UnlockKey,
} from "@pq402xyz/sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sweep } from "../src/lib/pay-settle";
import {
  agent, authorizationKey, bearer, buyer, byThemselves, call, claimFor, facilitatorAddress, fastTimers, MAINNET, newLink, newSession, otherAgent, payWith, PRODUCT, receiptKey, resetWorld, send, signEdgenet, signMainnet, stubRedis, world,
  type Answer, type Signed,
} from "./pay-helpers";

vi.mock("../src/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
vi.mock("@/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
/** Every webhook that would leave the server. */
const hooks: string[] = [];
vi.mock("../src/lib/ssrf", async (original) => ({
  ...(await original<object>()),
  postPublic: async (_: string, headers: object, body: string) => { hooks.push(body, JSON.stringify(headers)); return { status: 204, latencyMs: 1, problem: null }; },
}));

const VALUE = "https://files.example.com/private/zebra-4417?key=quagga-stripes-4417";
/** Any of these in an answer or a stored record is a leak. */
const MARKS = ["zebra-4417", "quagga-stripes-4417", "files.example.com"];
const fulfillment = { kind: "url", value: VALUE, label: "Course files" };
const key32 = () => randomBytes(32).toString("base64");
beforeEach(() => { resetWorld(); vi.stubEnv("PQ402_VAULT_KEY", key32()); });

/** The site's API for a client that runs outside of it. */
const site = (change: (body: object) => object = (body) => body) => (async (url: string, init: RequestInit = {}) => {
  if (String(url).endsWith("/status")) return Response.json(await world.facilitator.getStatus());
  if (!String(url).startsWith("https://pq402.com/")) return world.edgenet.fetch(url, init);
  return send((init.method ?? "GET") as "GET", String(url).split("/api/v1")[1]!, init.body ? change(JSON.parse(String(init.body)) as object) : undefined, init.headers as HeadersInit);
}) as typeof fetch;
const kem = (key: UnlockKey) => ({ kemPublicKey: bytesToBase64(unlockKeyPair(key).publicKey) });
const envelopeOf = (receiptId: string) => call("GET", `/pay/receipts/${receiptId}/fulfillment`) as Promise<Answer & { envelope: unknown }>;
type Bought = Answer & { order: CheckoutOrder; fulfillment: unknown };
const open = (paid: { order: unknown; receipt: unknown }, envelope: unknown, unlockKey: UnlockKey) => unlockFulfillment({ order: paid.order, receipt: paid.receipt, envelope, unlockKey }, receiptKey.publicKey);
const unlocked = { unlocked: true, fulfillment: { kind: "url", label: "Course files", value: VALUE } };
function noLeak(text: string): void {
  for (const mark of MARKS) {
    expect(text).not.toContain(mark);
    // Base64 of it, at each of the three offsets.
    for (let i = 0; i < 3; i += 1) {
      const encoded = Buffer.from("x".repeat(i) + mark).toString("base64").slice(i ? 4 : 0, -4);
      // The text is full of random signatures. Four characters turn up in one by chance, and eight as good as never.
      expect(encoded.length).toBeGreaterThanOrEqual(8);
      expect(text).not.toContain(encoded);
    }
  }
}

describe("what a purchase unlocks", () => {
  it.each([["a link", newLink], ["a session", newSession]])("goes to the buyer of %s, in the answer and again later", async (_, make) => {
    const { id } = await make({ fulfillment });
    const key = createUnlockKey(id);
    const signed = await signEdgenet(id, kem(key));
    const paid = (await payWith(id, signed)) as Bought;
    expect(paid.status, paid.message).toBe(200);
    expect(verifyCheckoutReceipt(paid, receiptKey.publicKey).valid).toBe(true);
    expect(await open(paid, paid.fulfillment, key)).toEqual(unlocked);
    const { envelope } = await envelopeOf(paid.receipt.hash);
    expect(await open(paid, envelope, key)).toEqual(unlocked);
    expect(await payWith(id, signed)).toMatchObject({ status: 200, repeated: true, fulfillment: paid.fulfillment });
  });
  it("goes to the buyer on Mainnet, also with extras in the order", async () => {
    const { id } = await newSession({ ...MAINNET, orderId: "A-1", promoCodes: [{ code: "HALF", percentBps: 5_000 }], fulfillment });
    const key = createUnlockKey(id);
    const paid = (await payWith(id, await signMainnet(id, { ...kem(key), promoCode: "HALF" }, { unlockKey: key }))) as Bought;
    expect(paid.status, paid.message).toBe(200);
    expect(paid.order.discount).not.toBe("0");
    expect(await open(paid, paid.fulfillment, key)).toEqual(unlocked);
  });
  it.each([
    [{ kind: "license", value: "AAAA-BBBB" }, { kind: "license", label: null, value: "AAAA-BBBB" }],
    [{ kind: "text", value: "line 1\r\nline 2 <b>x</b>" }, { kind: "text", label: null, value: "line 1\nline 2 <b>x</b>" }],
    [{ kind: "text", value: "ü€😀".repeat(1_000) }, { kind: "text", label: null, value: "ü€😀".repeat(1_000) }],
    [{ kind: "invite", value: "https://chat.example.com/i/1" }, { kind: "invite", label: null, value: "https://chat.example.com/i/1" }],
  ])("comes out as it went in: %o", async (input, output) => {
    const { id } = await newLink({ fulfillment: input });
    const key = createUnlockKey(id);
    const paid = (await payWith(id, await signEdgenet(id, kem(key)))) as Bought;
    expect(await open(paid, paid.fulfillment, key)).toEqual({ unlocked: true, fulfillment: output });
  });
  it.each([["a product", {}], ["agent credits", { mode: "agent-credits", creditLifetimeSeconds: 86_400 }]])("works through payCheckout, which makes the key itself, for %s", async (_, change) => {
    const { id } = await newLink({ ...change, fulfillment });
    let saved: UnlockKey | undefined;
    const bought = await payCheckout(id, { fetch: site(), signer: agent, onSigned: (_payment, key) => { saved = key; } });
    expect(bought).toMatchObject({ fulfillment: unlocked.fulfillment, unlockKey: saved });
    expect(saved).toBeDefined();
    expect(await getFulfillment({ order: bought.order, receipt: bought.receipt }, saved!, { fetch: site(), receiptKey: receiptKey.publicKey })).toEqual(unlocked.fulfillment);
  });
  it("is what it was when the order was priced, and later buyers get the new one", async () => {
    const { id, token } = await newLink({ fulfillment });
    const [first, second] = [createUnlockKey(id), createUnlockKey(id)];
    const before = await signEdgenet(id, kem(first));
    expect((await call("POST", `/pay/links/${id}`, { fulfillment: { kind: "license", value: "NEW-1" } }, bearer(token))).link.fulfillment).toEqual({ kind: "license", label: null });
    const old = (await payWith(id, before)) as Bought;
    expect(await open(old, old.fulfillment, first)).toEqual(unlocked);
    const after = (await payWith(id, await signEdgenet(id, kem(second), otherAgent))) as Bought;
    expect(await open(after, after.fulfillment, second)).toMatchObject({ fulfillment: { kind: "license", value: "NEW-1" } });
  });
  it("can be removed, and then nothing is promised. It can't be added later", async () => {
    const { id, token } = await newSession({ fulfillment });
    expect(await call("POST", `/checkout/sessions/${id}`, { fulfillment: null })).toMatchObject({ status: 401 });
    expect(await call("POST", `/checkout/sessions/${id}`, { fulfillment: null }, bearer((await newLink()).token))).toMatchObject({ status: 404 });
    expect((await call("POST", `/checkout/sessions/${id}`, { fulfillment: null }, bearer(token))).session.fulfillment).toBeNull();
    expect(await call("POST", `/checkout/sessions/${id}`, { fulfillment }, bearer(token))).toMatchObject({ status: 409, error: "fulfillment_not_configured" });
    const paid = (await payWith(id, await signEdgenet(id))) as Bought;
    expect([paid.status, paid.fulfillment]).toEqual([200, undefined]);
    expect(await envelopeOf(paid.receipt.hash)).toMatchObject({ status: 404, error: "fulfillment_not_found" });
  });
});

describe("a buyer who sent no key", () => {
  it("is told before paying, and the terms name no order to pay", async () => {
    const edgenet = await newLink({ fulfillment }), mainnet = await newLink({ ...MAINNET, fulfillment });
    const terms = await call("GET", `/pay/${edgenet.id}`);
    expect(terms).toMatchObject({ status: 402, error: "fulfillment_key_required" });
    expect(terms.accepts[0]!.extra).toMatchObject({ fulfillment: { kind: "url", label: "Course files", requires: "kemPublicKey" } });
    expect(terms.accepts[0]!.extra!.orderDigest).toBeUndefined();
    // An older client sends a Mainnet transfer by itself, so it gets nothing that it could pay.
    expect(await call("GET", `/pay/${mainnet.id}`)).toMatchObject({ status: 402, error: "fulfillment_key_required", accepts: [] });
    for (const { id } of [edgenet, mainnet]) expect(await call("POST", `/pay/${id}`, {})).toMatchObject({ status: 400, error: "fulfillment_key_required", charged: false });
  });
  it("isn't charged when an older client pays anyway", async () => {
    const { id } = await newLink({ fulfillment });
    const plain = await signEdgenet((await newLink()).id);
    for (const orderDigest of [undefined, plain.orderDigest]) expect((await payWith(id, { paymentPayload: plain.paymentPayload, orderDigest })).charged).toBe(false);
    expect(world.edgenet.sent).toEqual([]);
  });
  it.each(["", "AAAA", 7, "A".repeat(1_580), "A".repeat(9_000)])("isn't charged for a key that is none: %s", async (kemPublicKey) => {
    const { id } = await newLink({ fulfillment });
    const answer = await call("POST", `/pay/${id}`, { kemPublicKey });
    expect([answer.status, answer.error, answer.charged]).toEqual([400, "invalid_kem_public_key", false]);
  });
});

describe("a thief with the payment", () => {
  /** Someone else prices the same checkout with a key of their own. */
  async function thiefs(id: string, extras: object = {}) {
    const key = createUnlockKey(id);
    const terms = (await call("POST", `/pay/${id}`, { ...kem(key), ...extras })).accepts[0]!;
    return { key, orderDigest: terms.extra!.orderDigest as string };
  }
  it.each([["a link", newLink], ["a session", newSession]])("who has the signed Edgenet transaction before PQ402 can't put their key to it, for %s", async (_, make) => {
    const { id } = await make({ fulfillment });
    const key = createUnlockKey(id);
    const signed = await signEdgenet(id, kem(key));
    const thief = await thiefs(id);
    const tries: Array<[string, unknown]> = [
      ["the buyer's claim", signed.fulfillmentClaim], ["none", undefined], ["not text", { length: 3228 }], ["not base64", "!".repeat(3228)],
      ["their own wallet's", claimFor(signed, otherAgent, thief.orderDigest)],
      ["the buyer's for another payment", claimFor(await signEdgenet(id, kem(key)), agent, thief.orderDigest)],
    ];
    for (const [name, claim] of tries) {
      expect(await payWith(id, { ...signed, orderDigest: thief.orderDigest, fulfillmentClaim: claim as string }), name).toMatchObject({ status: 403, error: "invalid_fulfillment_claim", charged: false });
    }
    expect(world.edgenet.sent).toEqual([]);
    // None of it used the payment up. The buyer still gets what they pay for.
    const paid = (await payWith(id, signed)) as Bought;
    expect(await open(paid, paid.fulfillment, key)).toEqual(unlocked);
  });
  it("who repeats a settled payment with their own order gets a refusal, and with the buyer's only the same envelope", async () => {
    const { id } = await newLink({ fulfillment });
    const signed = await signEdgenet(id, kem(createUnlockKey(id)));
    const paid = (await payWith(id, signed)) as Bought;
    const thief = await thiefs(id);
    expect(await payWith(id, { ...signed, orderDigest: thief.orderDigest })).toMatchObject({ status: 409, error: "payment_already_used" });
    expect(await payWith(id, { ...signed, orderDigest: thief.orderDigest, fulfillmentClaim: claimFor(signed, otherAgent, thief.orderDigest) })).toMatchObject({ status: 409 });
    for (const answer of [await payWith(id, signed), await payWith(id, { paymentPayload: signed.paymentPayload })]) {
      expect((answer as Bought).fulfillment).toEqual(paid.fulfillment);
      expect(await open(paid, (answer as Bought).fulfillment, thief.key)).toMatchObject({ unlocked: false, reason: "wrong_unlock_key" });
    }
    // Everything that is public: order, receipt, receipt ID and envelope. The key hash in the order can't be changed under the signature.
    const { envelope } = await envelopeOf(paid.receipt.hash);
    expect(await open({ order: { ...paid.order, fulfillmentKey: thief.key.fulfillmentKey }, receipt: paid.receipt }, envelope, thief.key)).toMatchObject({ unlocked: false, reason: "order_mismatch" });
  });
  it("can't use it for another checkout", async () => {
    const [cheap, dear] = [await newLink({ fulfillment: { kind: "text", value: "cheap" } }), await newLink({ fulfillment })];
    const signed = await signEdgenet(cheap.id, kem(createUnlockKey(cheap.id)));
    const thief = await thiefs(dear.id);
    expect(await payWith(dear.id, { ...signed, orderDigest: thief.orderDigest })).toMatchObject({ status: 403, charged: false });
    expect(await payWith(dear.id, signed)).toMatchObject({ charged: false });
    expect((await payWith(cheap.id, signed)).status).toBe(200);
    expect(await payWith(dear.id, { ...signed, orderDigest: thief.orderDigest, fulfillmentClaim: claimFor(signed, agent, thief.orderDigest) })).toMatchObject({ status: 409, error: "payment_already_used" });
  });
  it("on Mainnet can't change the order that the authorization names, before or after it landed", async () => {
    const { id } = await newLink({ ...MAINNET, fulfillment });
    const key = createUnlockKey(id);
    const signed = await signMainnet(id, kem(key), { unlockKey: key });
    const thief = await thiefs(id);
    const payload = signed.paymentPayload.payload as unknown as { authorization: { fields: Parameters<typeof signBridgeAuthorization>[0] } };
    const forged = { ...signed, orderDigest: thief.orderDigest, paymentPayload: { ...signed.paymentPayload, payload: { ...payload, authorization: signBridgeAuthorization({ ...payload.authorization.fields, order: thief.orderDigest }, authorizationKey) } } } as unknown as Signed;
    const bare = { ...signed, orderDigest: thief.orderDigest };
    for (const attack of [bare, forged]) expect(await payWith(id, attack)).toMatchObject({ status: 402, charged: false });
    expect(world.mainnet.sent).toEqual([]);
    world.mainnet.land(signed.wire);
    for (const attack of [bare, forged]) {
      expect((await payWith(id, attack)).status).toBe(402);
      expect((await payWith(id, byThemselves(attack))).status).toBe(402);
    }
    const paid = (await payWith(id, byThemselves(signed))) as Bought;
    expect(await open(paid, paid.fulfillment, key)).toEqual(unlocked);
    for (const attack of [bare, forged]) expect((await payWith(id, attack)).status).toBeGreaterThanOrEqual(402);
  });
  it("in between can't have a buyer sign for a key that isn't theirs", async () => {
    const { id } = await newLink({ ...MAINNET, fulfillment }), edgenet = await newLink({ fulfillment });
    const thief = createUnlockKey(id);
    await expect(signMainnet(id, kem(thief), { unlockKey: createUnlockKey(id) })).rejects.toThrow("unlock key");
    await expect(signMainnet(id, kem(thief))).rejects.toThrow("unlock key");
    const relay = site((body) => ("kemPublicKey" in body ? { ...body, ...kem(thief) } : body));
    await expect(payCheckout(edgenet.id, { fetch: relay, signer: agent })).rejects.toThrow("unlock key");
    expect([...world.edgenet.sent, ...world.mainnet.sent]).toEqual([]);
  });
});

describe("nothing without a settled payment", () => {
  it("answers nothing for made-up receipts, not even ones that PQ402's own key signed", async () => {
    const { id } = await newLink({ fulfillment });
    const key = createUnlockKey(id);
    const terms = (await call("POST", `/pay/${id}`, kem(key))).accepts[0]!;
    // `/settle` signs a receipt for whatever order digest someone names, so a receipt alone is no proof here.
    const receipt: SignedDeliveryReceipt = signDeliveryReceipt({
      mode: "solana-edgenet-pq", network: "solana-edgenet-pq", transaction: "1".repeat(43), payer: facilitatorAddress, payTo: PRODUCT.payTo, amount: "2000000", asset: "SOL", resource: "https://pq402.com/x", settledAt: new Date().toISOString(),
      order: terms.extra!.orderDigest as string,
    }, receiptKey);
    for (const guess of [receipt.hash, terms.extra!.orderDigest as string, "0".repeat(64)]) expect(await envelopeOf(guess)).toMatchObject({ status: 404, error: "fulfillment_not_found" });
    expect((await envelopeOf("nonsense")).status).toBe(404);
  });
  it("releases nothing while a payment is unsettled, or after it failed", async () => {
    const redis = stubRedis();
    const { id } = await newSession({ fulfillment });
    const key = createUnlockKey(id);
    const signed = await signEdgenet(id, kem(key));
    fastTimers();
    world.edgenet.onSend = () => {};
    const waiting = await payWith(id, signed);
    expect(waiting).toMatchObject({ charged: "unknown", error: "payment_processing" });
    expect((waiting as Bought).fulfillment).toBeUndefined();
    expect([...redis.data.keys()].filter((name) => name.includes("fulfillment"))).toEqual([]);
    world.edgenet.land(base64ToBytes((signed.paymentPayload.payload as { transaction: string }).transaction), { err: { InstructionError: [0, "Custom"] } });
    const failed = await payWith(id, signed);
    expect([failed.status, (failed as Bought).fulfillment]).toEqual([402, undefined]);
    expect([...redis.data.keys()].filter((name) => name.includes("fulfillment"))).toEqual([]);
  });
  it("waits for a Mainnet transfer to be final", async () => {
    const { id } = await newLink({ ...MAINNET, fulfillment });
    const key = createUnlockKey(id);
    const signed = await signMainnet(id, kem(key), { unlockKey: key });
    world.mainnet.land(signed.wire, { level: "confirmed" });
    fastTimers();
    const early = await payWith(id, byThemselves(signed));
    expect([early.charged, (early as Bought).fulfillment]).toEqual(["unknown", undefined]);
  }, 60_000);
  it("refuses a payment of another amount", async () => {
    const [cheap, dear] = [await newLink({ lineItems: [{ description: "x", quantity: 1, unitAmount: "1000000" }] }), await newLink({ fulfillment })];
    const signed = await signEdgenet(cheap.id);
    const { orderDigest } = await signEdgenet(dear.id, kem(createUnlockKey(dear.id)));
    expect(await payWith(dear.id, { ...signed, orderDigest, fulfillmentClaim: claimFor(signed, agent, orderDigest) })).toMatchObject({ status: 402, charged: false });
  });
});

describe("payments that really moved money", () => {
  it("each get an envelope, the second one for a single order too", async () => {
    const { id } = await newSession({ ...MAINNET, fulfillment });
    const keys = [createUnlockKey(id), createUnlockKey(id)];
    const signed = [await signMainnet(id, kem(keys[0]!), { unlockKey: keys[0] }), await signMainnet(id, kem(keys[1]!), { unlockKey: keys[1] })];
    for (const { wire } of signed) world.mainnet.land(wire);
    for (const [i, one] of signed.entries()) {
      const paid = (await payWith(id, byThemselves(one))) as Bought;
      expect(await open(paid, paid.fulfillment, keys[i]!)).toEqual(unlocked);
      expect(await open(paid, paid.fulfillment, keys[1 - i]!)).toMatchObject({ unlocked: false });
    }
  });
  it("by QR code deliver to the page that showed it", async () => {
    const { id } = await newLink({ ...MAINNET, fulfillment });
    const key = createUnlockKey(id);
    const terms = (await call("POST", `/pay/${id}`, kem(key))).accepts[0]!;
    const order = terms.extra!.order as CheckoutOrder;
    const authorization = signBridgeAuthorization({
      payTo: order.payTo, amount: order.total, asset: order.asset, resource: `https://pq402.com/api/v1/pay/${id}`, nonce: bytesToBase64(crypto.getRandomValues(new Uint8Array(16))),
      expiresAt: new Date(Date.now() + 900_000).toISOString(), order: terms.extra!.orderDigest as string,
    }, authorizationKey);
    // A code for the order without a key can't be made, nor one whose authorization names another order.
    const other = (await call("POST", `/pay/${id}`, kem(createUnlockKey(id)))).accepts[0]!.extra!.orderDigest;
    expect((await call("POST", `/pay/${id}/qr`, { orderDigest: other, authorization })).status).toBe(402);
    const { attemptId } = await call("POST", `/pay/${id}/qr`, { orderDigest: terms.extra!.orderDigest, authorization }) as Answer & { attemptId: string };
    const { transaction } = await call("POST", `/pay/qr/${attemptId}`, { account: buyer.address }) as Answer & { transaction: string };
    world.mainnet.land(await buyer.signTransaction(base64ToBytes(transaction)));
    const done = await call("GET", `/pay/qr/${attemptId}/status`) as Answer & { receiptId: string };
    noLeak(JSON.stringify(done));
    const receipt = await call("GET", `/pay/receipts/${done.receiptId}`) as Bought;
    expect(await open(receipt, (await envelopeOf(done.receiptId)).envelope, key)).toEqual(unlocked);
  });
});

describe("leaks", () => {
  it("has the value in no answer and in no stored record", async () => {
    const redis = stubRedis();
    const logs = (["log", "warn", "error", "info", "debug"] as const).map((name) => vi.spyOn(console, name).mockImplementation(() => {}));
    const { id, token } = await newLink({ fulfillment, webhookUrl: "https://hooks.example/x" });
    const headers = { ...bearer(token), "idempotency-key": "once" };
    const body = { ...PRODUCT, orderId: "A-1", fulfillment };
    const session = await call("POST", "/checkout/sessions", body, headers);
    const answers: unknown[] = [session, await call("POST", "/checkout/sessions", body, headers), await call("POST", "/checkout/sessions", { ...body, fulfillment: { ...fulfillment, value: `${VALUE}2` } }, headers)];
    expect((answers[2] as Answer).status).toBe(409);
    const signed = await signEdgenet(id, kem(createUnlockKey(id)));
    const paid = (await payWith(id, signed)) as Bought;
    expect(paid.status, paid.message).toBe(200);
    answers.push(paid, await payWith(id, signed), await envelopeOf(paid.receipt.hash));
    for (const [method, path, how] of [
      ["GET", `/pay/links/${id}`], ["GET", `/pay/links/${id}`, bearer(token)], ["GET", `/checkout/sessions/${session.session.id}`], ["GET", `/checkout/sessions/${session.session.id}`, bearer(token)], ["GET", `/pay/${id}`], ["GET", `/pay/${session.session.id}`],
      ["GET", `/pay/receipts/${paid.receipt.hash}`], ["GET", "/pay/dashboard", bearer(token)], ["GET", `/pay/dashboard?wallet=${PRODUCT.payTo}`],
    ] as Array<["GET", string, HeadersInit?]>) answers.push(await call(method, path, undefined, how));
    answers.push(await call("POST", `/pay/links/${id}`, { status: "paused" }, bearer(token)));
    await sweep();
    noLeak(JSON.stringify(answers));
    noLeak(JSON.stringify([...redis.data]) + JSON.stringify([...redis.sets].map(([name, set]) => [name, [...set]])));
    noLeak(JSON.stringify(redis.commands));
    noLeak(JSON.stringify(logs.map((spy) => spy.mock.calls)));
    expect(JSON.stringify([...redis.data])).toContain("ciphertext");
    expect(hooks.length).toBeGreaterThan(0);
    noLeak(hooks.join("\n"));
    expect(JSON.stringify([...redis.data]) + JSON.stringify(answers)).not.toContain(process.env.PQ402_VAULT_KEY);
  });
  it("doesn't let the store check a guess against the hash of an idempotent request", async () => {
    const { token } = await newLink();
    const redis = stubRedis();
    const own = await call("POST", "/checkout/sessions", { ...PRODUCT, fulfillment: { kind: "license", value: "1234" } }, { ...bearer(token), "idempotency-key": "k" }).catch(() => null);
    const { hashText } = await import("../src/lib/pay-settle");
    const { canonicalJson } = await import("@pq402xyz/sdk");
    expect(own).not.toBeNull();
    expect(JSON.stringify([...redis.data])).not.toContain(hashText(canonicalJson({ ...PRODUCT, fulfillment: { kind: "license", value: "1234" } })));
  });
  it.each([
    [{ kind: "url", value: "http://zebra-4417.example.com" }], [{ kind: "url", value: "javascript:alert('zebra-4417')" }], [{ kind: "url", value: "https://user:quagga@example.com/zebra-4417" }], [{ kind: "invite", value: `https://e.example/zebra-4417${"a".repeat(2_048)}` }],
    [{ kind: "license", value: "zebra-4417\nquagga-stripes-4417" }], [{ kind: "text", value: "zebra-4417\u202Equagga-stripes-4417" }], [{ kind: "text", value: "zebra-4417\u0000" }], [{ kind: "text", value: `zebra-4417${"a".repeat(4_000)}` }], [{ kind: "text", value: "   " }], [{ kind: "text", value: { a: "zebra-4417" } }],
    [{ kind: "zebra-4417", value: "x" }], [{ kind: "text", value: "x", label: "a\u200Bzebra-4417" }], [{ kind: "text", value: "x", label: "a".repeat(81) }], [{ kind: "text", value: "x", extra: "zebra-4417" }], ["zebra-4417"], [[]],
  ])("refuses %j without repeating it", async (bad) => {
    const answer = await call("POST", "/pay/links", { ...PRODUCT, fulfillment: bad });
    expect(answer.status).toBe(400);
    noLeak(JSON.stringify(answer));
  });
});

describe("the vault", () => {
  const recordOf = (redis: ReturnType<typeof stubRedis>, id: string) => { const [name, text] = [...redis.data].find(([key]) => key.endsWith(id))!; return { name, record: JSON.parse(text) as { fulfillment: Record<string, string> } }; };
  it.each(["", "short", Buffer.alloc(31).toString("base64"), Buffer.alloc(33).toString("base64"), "not base64 at all, but long enough to be a key"])("refuses to make a checkout with the key %j on Vercel", async (bad) => {
    stubRedis(); vi.stubEnv("PQ402_VAULT_KEY", bad); vi.stubEnv("VERCEL", "1");
    for (const path of ["/pay/links", "/checkout/sessions"]) expect(await call("POST", path, { ...PRODUCT, fulfillment })).toMatchObject({ status: 503, error: "fulfillment_unavailable", charged: false });
    expect((await call("POST", "/pay/links", PRODUCT)).status).toBe(201);
  });
  it("has a throwaway key only where the records are in memory too", async () => {
    vi.stubEnv("PQ402_VAULT_KEY", "");
    expect((await call("POST", "/pay/links", { ...PRODUCT, fulfillment })).status).toBe(201);
    stubRedis();
    expect((await call("POST", "/pay/links", { ...PRODUCT, fulfillment })).status).toBe(503);
    vi.unstubAllGlobals(); resetWorld(); vi.stubEnv("PQ402_VAULT_KEY", "wrong");
    expect((await call("POST", "/pay/links", { ...PRODUCT, fulfillment })).status).toBe(503);
  });
  it("reads values of the previous key and seals them again with the new one", async () => {
    const redis = stubRedis();
    const { id } = await newLink({ fulfillment });
    const before = recordOf(redis, id).record.fulfillment;
    vi.stubEnv("PQ402_VAULT_KEY_PREVIOUS", process.env.PQ402_VAULT_KEY!); vi.stubEnv("PQ402_VAULT_KEY", key32());
    const key = createUnlockKey(id);
    const signed = await signEdgenet(id, kem(key));
    const after = recordOf(redis, id).record.fulfillment;
    expect(after.keyId).not.toBe(before.keyId);
    expect([after.iv === before.iv, after.commitment]).toEqual([false, before.commitment]);
    vi.stubEnv("PQ402_VAULT_KEY_PREVIOUS", "");
    const paid = (await payWith(id, signed)) as Bought;
    expect(await open(paid, paid.fulfillment, key)).toEqual(unlocked);
  });
  it("sells nothing that it can't open, and keeps what was already paid for until it can", async () => {
    const { id } = await newLink({ ...MAINNET, fulfillment });
    const key = createUnlockKey(id);
    const [first, second] = [await signMainnet(id, kem(key), { unlockKey: key }), await signMainnet(id, kem(key), { unlockKey: key })];
    const right = process.env.PQ402_VAULT_KEY!;
    vi.stubEnv("PQ402_VAULT_KEY", key32());
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await call("POST", `/pay/${id}`, kem(key))).toMatchObject({ status: 503, error: "fulfillment_unavailable", charged: false });
    expect(await payWith(id, first)).toMatchObject({ status: 503, charged: false });
    expect(world.mainnet.sent).toEqual([]);
    // This one was sent by the payer, so it is settled whatever happens to the value.
    world.mainnet.land(second.wire);
    const paid = (await payWith(id, byThemselves(second))) as Bought;
    expect([paid.status, paid.fulfillment]).toEqual([200, undefined]);
    expect(await envelopeOf(paid.receipt.hash)).toMatchObject({ status: 503, error: "fulfillment_unavailable" });
    vi.stubEnv("PQ402_VAULT_KEY", right);
    expect(await open(paid, (await envelopeOf(paid.receipt.hash)).envelope, key)).toEqual(unlocked);
  });
  it("opens no record that was changed, or moved from another checkout", async () => {
    const redis = stubRedis();
    const [a, b] = [await newLink({ fulfillment }), await newLink({ fulfillment: { ...fulfillment, value: "https://other.example.com/" } })];
    const { name, record } = recordOf(redis, a.id);
    const flip = (text: string) => { const bytes = Buffer.from(text, "base64"); bytes[0]! ^= 1; return bytes.toString("base64"); };
    const good = record.fulfillment;
    const { fulfillment: moved } = recordOf(redis, b.id).record;
    for (const bad of [
      { ...good, ciphertext: flip(good.ciphertext!) }, { ...good, iv: flip(good.iv!) }, { ...good, ciphertext: good.ciphertext!.slice(0, 16) }, { ...good, kind: "invite" }, { ...good, label: "Something else" }, { ...good, commitment: "0".repeat(64) }, { ...good, keyId: "0".repeat(16) }, moved,
    ]) {
      redis.data.set(name, JSON.stringify({ ...record, fulfillment: bad }));
      expect(await call("POST", `/pay/${a.id}`, kem(createUnlockKey(a.id)))).toMatchObject({ status: 503, error: "fulfillment_unavailable", charged: false });
    }
    redis.data.set(name, JSON.stringify(record));
    expect((await call("POST", `/pay/${a.id}`, kem(createUnlockKey(a.id)))).status).toBe(402);
  });
  it("uses a new IV and salt each time", async () => {
    const redis = stubRedis();
    const [a, b] = [await newLink({ fulfillment }), await newLink({ fulfillment })].map(({ id }) => recordOf(redis, id).record.fulfillment);
    for (const field of ["iv", "ciphertext", "commitment"]) expect(a![field]).not.toBe(b![field]);
  });
});

it("tells the buyer when the value isn't the one that the order committed to", async () => {
  const { id } = await newLink({ fulfillment });
  const key = createUnlockKey(id);
  const paid = (await payWith(id, await signEdgenet(id, kem(key)))) as Bought;
  const { encryptPaidResponse } = await import("@pq402xyz/sdk");
  const swapped = await encryptPaidResponse({ publicKey: unlockKeyPair(key).publicKey, receiptId: paid.receipt.hash, body: JSON.stringify({ v: 1, kind: "url", label: null, value: "https://evil.example/", salt: "0".repeat(64) }) });
  expect(await open(paid, swapped, key)).toEqual({ unlocked: false, reason: "fulfillment_mismatch" });
});
