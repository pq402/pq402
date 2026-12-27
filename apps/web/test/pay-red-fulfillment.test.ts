import { randomBytes } from "node:crypto";
import { bytesToBase64, createUnlockKey, fulfillmentKeyHash, payCheckout, signBridgeAuthorization, signFulfillmentClaim, unlockFulfillment, unlockKeyPair, type CheckoutOrder, type UnlockKey } from "@pq402xyz/sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  agent, authorizationKey, bearer, buyer, call, claimFor, edgenetId, MAINNET, newLink, newSession, ORIGIN, otherAgent, payWith, PRODUCT, receiptKey, resetWorld, send, signEdgenet, signMainnet, stubRedis, world, type Answer, type Signed,
} from "./pay-helpers";

vi.mock("../src/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);
vi.mock("@/lib/facilitator", async () => (await import("./pay-world")).facilitatorDouble);

/** Attacks on instant access. The tests named LIMIT show what is documented in the threat model and not prevented. */
const SECRET = "https://files.example.com/zebra-4417";
const fulfillment = { kind: "url", value: SECRET, label: "Pro, for life" };
beforeEach(() => { resetWorld(); vi.stubEnv("PQ402_VAULT_KEY", randomBytes(32).toString("base64")); });

type Paid = Answer & { order: CheckoutOrder; fulfillment: { ciphertext: string } };
const kem = (key: UnlockKey) => ({ kemPublicKey: bytesToBase64(unlockKeyPair(key).publicKey) });
const open = (paid: { order: unknown; receipt: unknown }, envelope: unknown, unlockKey: UnlockKey) => unlockFulfillment({ order: paid.order, receipt: paid.receipt, envelope, unlockKey }, receiptKey.publicKey);
const price = async (id: string, extras: object) => (await call("POST", `/pay/${id}`, extras)).accepts[0]!.extra as { orderDigest: string; order: CheckoutOrder };
const site = (async (url: string, init: RequestInit = {}) => {
  if (String(url).endsWith("/status")) return Response.json(await world.facilitator.getStatus());
  if (!String(url).startsWith(ORIGIN)) return world.edgenet.fetch(url, init);
  return send((init.method ?? "GET") as "GET", String(url).split("/api/v1")[1]!, init.body ? JSON.parse(String(init.body)) : undefined, init.headers as HeadersInit);
}) as typeof fetch;

describe("a thief who has the whole signed payment before it is sent", () => {
  it("wins no race on Edgenet, with any claim", async () => {
    const { id } = await newLink({ fulfillment });
    const mine = createUnlockKey(id), theirs = createUnlockKey(id);
    const signed = await signEdgenet(id, kem(mine));
    const bad = await price(id, kem(theirs));
    const transaction = edgenetId(signed);
    const steal = (fulfillmentClaim?: string) => payWith(id, { ...signed, orderDigest: bad.orderDigest, fulfillmentClaim } as Signed);
    const tries = [undefined, "", signed.fulfillmentClaim, claimFor(signed, otherAgent, bad.orderDigest), signFulfillmentClaim({ orderDigest: bad.orderDigest, transaction }, otherAgent.secretKey!), "A".repeat(3228)];
    const answers = await Promise.all([...tries.map(steal), payWith(id, signed)]);
    for (const answer of answers.slice(0, -1)) { expect(answer.status).not.toBe(200); expect(answer.fulfillment).toBeUndefined(); }
    const paid = answers.at(-1) as Paid;
    expect(paid.status, paid.message).toBe(200);
    expect(await open(paid, paid.fulfillment, mine)).toMatchObject({ unlocked: true });
    expect((await open(paid, paid.fulfillment, theirs)).unlocked).toBe(false);
    for (const claim of tries) expect((await steal(claim)).status).toBe(409);
  });
  it("wins no race on Mainnet, by address or by QR code", async () => {
    const { id } = await newLink({ ...MAINNET, fulfillment });
    const mine = createUnlockKey(id), theirs = createUnlockKey(id);
    const signed = await signMainnet(id, kem(mine), { unlockKey: mine });
    const bad = await price(id, kem(theirs));
    const own = signBridgeAuthorization({ payTo: bad.order.payTo, amount: bad.order.total, asset: bad.order.asset, resource: `${ORIGIN}/api/v1/pay/${id}`, order: bad.orderDigest, nonce: bytesToBase64(randomBytes(16)), expiresAt: new Date(Date.now() + 600_000).toISOString() }, authorizationKey);
    const swapped = { ...signed, orderDigest: bad.orderDigest };
    const forged = { ...swapped, paymentPayload: { ...signed.paymentPayload, payload: { ...signed.paymentPayload.payload, authorization: own } } } as unknown as Signed;
    for (const attempt of [swapped, forged]) expect((await payWith(id, attempt)).status).toBe(402);
    const paid = (await payWith(id, signed)) as Paid;
    expect(paid.status, paid.message).toBe(200);
    for (const attempt of [swapped, forged]) { const answer = await payWith(id, attempt); expect(answer.status).not.toBe(200); expect(answer.fulfillment).toBeUndefined(); }
    // A QR code for the thief's order doesn't pick up the buyer's transfer.
    const qr = (await call("POST", `/pay/${id}/qr`, { orderDigest: bad.orderDigest, authorization: own })) as Answer & { attemptId: string };
    expect((await call("POST", `/pay/qr/${qr.attemptId}`, { account: buyer.address })).status).toBe(200);
    expect(await call("GET", `/pay/qr/${qr.attemptId}/status`)).toMatchObject({ state: "waiting" });
  });
});

describe("weaknesses", () => {
  /** A leaked store token can write as well as read. */
  it("a made-up receipt in the store doesn't open a value", async () => {
    const redis = stubRedis();
    const { id } = await newLink({ fulfillment });
    const { fulfillment: sealed } = JSON.parse(redis.data.get(`pq402:pay:checkout:${id}`)!) as { fulfillment: { commitment: string } };
    const theirs = createUnlockKey(id);
    const { kemPublicKey } = kem(theirs);
    const fake = "ab".repeat(32);
    redis.data.set(`pq402:pay:fulfillment:${fake}`, JSON.stringify({ v: 1, held: { sealed, kemPublicKey } }));
    redis.data.set(`pq402:pay:receipt:${fake}`, JSON.stringify({ id: fake, order: { checkoutId: id, fulfillmentKey: theirs.fulfillmentKey, fulfillmentCommitment: sealed.commitment } }));
    expect(await call("GET", `/pay/receipts/${fake}/fulfillment`)).toMatchObject({ status: 503, error: "fulfillment_unavailable" });
    expect(world.edgenet.sent).toHaveLength(0);
  });
  it("the length of the ciphertext doesn't show how long a short value is", async () => {
    const lengthOf = async (value: string) => {
      const { id } = await newLink({ fulfillment: { kind: "license", value } });
      const paid = (await payWith(id, await signEdgenet(id, kem(createUnlockKey(id))))) as Paid;
      const { envelope } = (await call("GET", `/pay/receipts/${paid.receipt.hash}/fulfillment`)) as Answer & { envelope: { ciphertext: string } };
      return Buffer.from(envelope.ciphertext, "base64").length;
    };
    const one = await lengthOf("A");
    for (const n of [4, 19, 300]) expect(await lengthOf("K".repeat(n))).toBe(one);
  });
  it("LIMIT: an unpaid request of 1.7 KB stores a multiple of itself, with a whole copy of the value each time", async () => {
    const redis = stubRedis();
    const { id } = await newLink({ fulfillment: { kind: "text", value: "漢".repeat(4_000) } });
    const before = [...redis.data.values()].join("").length;
    const body = kem(createUnlockKey(id));
    for (let i = 0; i < 5; i += 1) expect((await call("POST", `/pay/${id}`, kem(createUnlockKey(id)))).status).toBe(402);
    const each = ([...redis.data.values()].join("").length - before) / 5;
    expect(each).toBeGreaterThan(8 * JSON.stringify(body).length);
  });
  it("LIMIT: the order doesn't say what kind and label the buyer was shown, and the SDK pays after they changed", async () => {
    const { id, token } = await newLink({ fulfillment });
    const shown = ((await call("GET", `/pay/links/${id}`)).link as { fulfillment?: unknown }).fulfillment;
    await call("POST", `/pay/links/${id}`, { fulfillment: { kind: "text", value: "Sorry", label: "Trial" } }, bearer(token));
    const paid = await payCheckout(id, { signer: agent, fetch: site } as never);
    expect(shown).toEqual({ kind: "url", label: "Pro, for life" });
    expect(paid.fulfillment).toEqual({ kind: "text", label: "Trial", value: "Sorry" });
    expect(JSON.stringify(paid.order)).not.toContain("Trial");
  });
  it("LIMIT: a merchant token and a known Idempotency-Key check guesses of a value", async () => {
    const { token } = await newLink();
    const make = (value: string) => call("POST", "/checkout/sessions", { ...PRODUCT, fulfillment: { kind: "license", value } }, { ...bearer(token), "idempotency-key": "order-1" });
    expect((await make("4417")).status).toBe(201);
    expect((await make("4416")).status).toBe(409);
    expect((await make("4417")).status).toBe(201);
  });
});

describe("other ways in that hold", () => {
  it("a removed value isn't replaced by an order that delivers nothing for a buyer who sent a key", async () => {
    const { id, token } = await newSession({ fulfillment });
    const mine = createUnlockKey(id);
    await call("POST", `/checkout/sessions/${id}`, { fulfillment: null }, bearer(token));
    await expect(payCheckout(id, { signer: agent, unlockKey: mine, fetch: site } as never)).rejects.toThrow(/unlock key/);
    expect(world.edgenet.sent).toHaveLength(0);
  });
  it("a value moved to a checkout of the attacker's own isn't opened there", async () => {
    const redis = stubRedis();
    const victim = await newLink({ fulfillment }), evil = await newLink({ fulfillment: { ...fulfillment, value: "https://x.example/" } });
    const at = (id: string) => `pq402:pay:checkout:${id}`;
    const sealed = (JSON.parse(redis.data.get(at(victim.id))!) as { fulfillment: unknown }).fulfillment;
    redis.data.set(at(evil.id), JSON.stringify({ ...JSON.parse(redis.data.get(at(evil.id))!) as object, fulfillment: sealed }));
    expect(await call("POST", `/pay/${evil.id}`, kem(createUnlockKey(evil.id)))).toMatchObject({ status: 503, error: "fulfillment_unavailable", charged: false });
  });
  it("odd keys and values are refused without repeating them", async () => {
    const { id } = await newLink({ fulfillment });
    const good = kem(createUnlockKey(id)).kemPublicKey;
    for (const kemPublicKey of [1, {}, [good], "", good.slice(4), `${good} `, "/".repeat(1580), good.replaceAll("+", "-")]) if (kemPublicKey !== good) expect((await call("POST", `/pay/${id}`, { kemPublicKey })).status).toBe(400);
    for (const value of ["javascript:alert(1)", "http://zebra.example", "https://u:p@zebra.example", "https://zebra", "data:text/html,zebra", "https://zebra.example/\u202Egpj", `https://zebra.example/${"a".repeat(3_000)}`, ["https://zebra.example"]]) {
      const answer = await call("POST", "/pay/links", { ...PRODUCT, fulfillment: { kind: "url", value } });
      expect(answer.status, String(value).slice(0, 40)).toBe(400);
      expect(JSON.stringify(answer)).not.toContain("zebra");
    }
    expect(fulfillmentKeyHash(unlockKeyPair(createUnlockKey(id)).publicKey)).toMatch(/^[0-9a-f]{64}$/);
  });
});
