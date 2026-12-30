import { describe, expect, it, vi } from "vitest";
import {
  bytesToBase64, deriveMlDsa65Keypair, HEADER_PQ402_KEY_ID, HEADER_PQ402_SIGNATURE, HEADER_PQ402_TIMESTAMP, receiptKeyFingerprint, signMlDsa65, signPQ402Webhook,
  signSettlementWebhook, utf8ToBytes, verifyPQ402Webhook, webhookKeyId, type VerifyPQ402WebhookInput,
} from "../src/index.js";

const key = deriveMlDsa65Keypair(new Uint8Array(32).fill(1));
const other = deriveMlDsa65Keypair(new Uint8Array(32).fill(2));
const rawBody = '{"eventId":"evt_1","type":"payment.settled","amount":"1000", "note":"données"}';
const at = 1_800_000_000;
const { headers } = signPQ402Webhook({ rawBody, secretKey: key.secretKey, timestamp: at });
const signature = headers[HEADER_PQ402_SIGNATURE]!;
const check = (over: Partial<VerifyPQ402WebhookInput> = {}) =>
  verifyPQ402Webhook({ rawBody, signature, timestamp: headers[HEADER_PQ402_TIMESTAMP], publicKey: key.publicKey, now: () => at * 1000, ...over });
const byHand = (message: string, context?: string) => `v1=${bytesToBase64(signMlDsa65(utf8ToBytes(message), key.secretKey, context ? { context: utf8ToBytes(context) } : {}))}`;

describe("webhooks with everything in the body", () => {
  it("accepts the exact body, as text or bytes, and any trusted key", async () => {
    const valid = { valid: true, eventId: "evt_1", timestamp: at };
    expect(await check()).toEqual(valid);
    expect(await check({ rawBody: utf8ToBytes(rawBody), timestamp: at, publicKey: [other.publicKey, bytesToBase64(key.publicKey)] })).toEqual(valid);
    expect(await check({ rawBody: new Uint8Array(Buffer.from(rawBody)) })).toEqual(valid);
  });

  it("names the key by the start of its fingerprint", () => {
    expect(headers).toEqual({ [HEADER_PQ402_SIGNATURE]: expect.stringMatching(/^v1=.{4412}$/) as string, [HEADER_PQ402_KEY_ID]: webhookKeyId(key.publicKey), [HEADER_PQ402_TIMESTAMP]: String(at) });
    expect(webhookKeyId(key.publicKey)).toMatch(/^[0-9a-f]{32}$/);
    expect(webhookKeyId(bytesToBase64(key.publicKey))).toBe(receiptKeyFingerprint(key.publicKey).slice(0, 32));
    expect(() => webhookKeyId("AAAA")).toThrow("ML-DSA-65");
  });

  it.each<[string, Partial<VerifyPQ402WebhookInput>, string]>([
    ["a changed body", { rawBody: rawBody.replace("1000", "9000") }, "invalid_signature"],
    ["JSON that was encoded again", { rawBody: JSON.stringify(JSON.parse(rawBody)) }, "invalid_signature"],
    ["a changed timestamp", { timestamp: String(at + 1) }, "invalid_signature"],
    ["another key", { publicKey: other.publicKey }, "invalid_signature"],
    ["no signature", { signature: null }, "missing_header"],
    ["no timestamp", { timestamp: undefined }, "missing_header"],
    ["a cut signature", { signature: signature.slice(0, -4) }, "invalid_header"],
    ["a signature without its version", { signature: signature.slice(3) }, "invalid_header"],
    ["a signature with a line break", { signature: `${signature}\n` }, "invalid_header"],
    ["a list of signatures", { signature: [signature, signature] as never }, "invalid_header"],
    ["a timestamp in another form", { timestamp: `0${at}` }, "invalid_header"],
    ["a timestamp in milliseconds", { timestamp: at * 1000 }, "timestamp_in_future"],
    ["a timestamp that isn't whole", { timestamp: at + 0.5 }, "invalid_header"],
    ["a body that is too long", { maxBodyBytes: 10 }, "body_too_large"],
    ["a webhook older than 300 seconds", { now: () => (at + 301) * 1000 }, "timestamp_too_old"],
    ["one older than maxAgeSec", { maxAgeSec: 5, now: () => (at + 6) * 1000 }, "timestamp_too_old"],
    ["one from more than 60 seconds ahead", { maxAgeSec: 9_999, now: () => (at - 61) * 1000 }, "timestamp_in_future"],
    ["a broken clock", { now: () => NaN }, "timestamp_too_old"],
  ])("refuses %s", async (_name, over, reason) => {
    const seen = vi.fn(() => false);
    expect(await check({ ...over, seen })).toEqual({ valid: false, reason });
    expect(seen).not.toHaveBeenCalled();
  });

  it("accepts the limits of its window", async () => {
    for (const offset of [300, -60]) expect((await check({ now: () => (at + offset) * 1000 })).valid).toBe(true);
  });

  it("reports replays, and fails closed if it can't tell", async () => {
    const ids = new Set<string>();
    const seen = (id: string) => ids.has(id) || !ids.add(id);
    expect((await check({ seen })).valid).toBe(true);
    expect(await check({ seen })).toEqual({ valid: false, reason: "duplicate_event" });
    expect(await check({ seen: () => Promise.reject(new Error("down")) })).toEqual({ valid: false, reason: "duplicate_check_failed" });
    expect((await check({ seen: (() => undefined) as never })).valid).toBe(false);
  });

  it("accepts the documented message only", async () => {
    const id = webhookKeyId(key.publicKey);
    const message = `pq402-webhook-v1\0${id}\0${at}\0${rawBody}`;
    expect(await check({ signature: byHand(message, "pq402-webhook") })).toMatchObject({ valid: true });
    for (const forged of [
      byHand(message), byHand(message, "pq402-settlement-webhook"), byHand(message, "pq402-archival-receipt"),
      byHand(message.replace(id, webhookKeyId(other.publicKey)), "pq402-webhook"),
      signSettlementWebhook({ body: rawBody, secretKey: key.secretKey, eventId: "evt_1", timestamp: at }).headers["PQ402-WEBHOOK-SIGNATURE"]!,
    ]) expect(await check({ signature: forged })).toEqual({ valid: false, reason: "invalid_signature" });
  });

  it.each(["", "null", "[]", "nonsense", '{"id":"evt_1"}', '{"eventId":7}', '{"eventId":"a b"}'])("refuses the signed body %j, which names no event", async (body) => {
    expect(await check({ rawBody: body, signature: byHand(`pq402-webhook-v1\0${webhookKeyId(key.publicKey)}\0${at}\0${body}`, "pq402-webhook") })).toEqual({ valid: false, reason: "invalid_body" });
    expect(() => signPQ402Webhook({ rawBody: body, secretKey: key.secretKey })).toThrow("eventId");
  });

  it("throws when it is called wrongly", async () => {
    await expect(check({ rawBody: { a: 1 } as never })).rejects.toThrow("must be the exact text or bytes");
    await expect(check({ publicKey: "AAAA" })).rejects.toThrow("ML-DSA-65");
    await expect(check({ publicKey: [] })).rejects.toThrow("trusted key");
    await expect(check({ maxAgeSec: NaN })).rejects.toThrow("maxAgeSec");
    expect(() => signPQ402Webhook({ rawBody, secretKey: key.secretKey, timestamp: 1.5 })).toThrow("timestamp");
  });
});
