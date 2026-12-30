import { createServer } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import {
  bytesToBase64,
  deriveMlDsa65Keypair,
  HEADER_WEBHOOK_ID,
  HEADER_WEBHOOK_SIGNATURE,
  HEADER_WEBHOOK_TIMESTAMP,
  signMlDsa65,
  signSettlementWebhook,
  utf8ToBytes,
  verifySettlementWebhook,
  type VerifySettlementWebhookInput,
} from "../src/index.js";

const key = deriveMlDsa65Keypair(new Uint8Array(32).fill(1));
const other = deriveMlDsa65Keypair(new Uint8Array(32).fill(2));
const body = '{"type":"settlement","amount":"1000", "note":"données"}';
const at = 1_800_000_000;
const signed = signSettlementWebhook({ body, secretKey: key.secretKey, eventId: "evt_1", timestamp: at });
const check = (over: Partial<VerifySettlementWebhookInput> = {}) =>
  verifySettlementWebhook({ body, headers: signed.headers, publicKey: key.publicKey, now: () => at * 1000, ...over });
const withHeader = (name: string, value: string) => ({ headers: { ...signed.headers, [name]: value } });

describe("signed webhooks", () => {
  it("accepts the exact body, as text or bytes, with any kind of headers and key", async () => {
    const valid = { valid: true, eventId: "evt_1", timestamp: at };
    expect(await check()).toEqual(valid);
    expect(await check({ body: utf8ToBytes(body), headers: new Headers(signed.headers), publicKey: bytesToBase64(key.publicKey) })).toEqual(valid);
    const lower = Object.fromEntries(Object.entries(signed.headers).map(([name, value]) => [name.toLowerCase(), value]));
    expect(await check({ headers: lower, publicKey: [other.publicKey, key.publicKey] })).toEqual(valid);
  });

  it.each<[string, Partial<VerifySettlementWebhookInput>, string]>([
    ["a changed body", { body: body.replace("1000", "9000") }, "invalid_signature"],
    ["JSON that was encoded again", { body: JSON.stringify(JSON.parse(body)) }, "invalid_signature"],
    ["a changed ID", withHeader(HEADER_WEBHOOK_ID, "evt_2"), "invalid_signature"],
    ["a changed timestamp", withHeader(HEADER_WEBHOOK_TIMESTAMP, String(at + 1)), "invalid_signature"],
    ["another key", { publicKey: other.publicKey }, "invalid_signature"],
    ["a missing header", { headers: { ...signed.headers, [HEADER_WEBHOOK_ID]: undefined } }, "missing_header"],
    ["a repeated header", { headers: { ...signed.headers, [HEADER_WEBHOOK_ID]: ["evt_1", "evt_1"] } }, "invalid_header"],
    ["an ID with a line break", withHeader(HEADER_WEBHOOK_ID, "evt_1\n"), "invalid_header"],
    ["a timestamp in another form", withHeader(HEADER_WEBHOOK_TIMESTAMP, `0${at}`), "invalid_header"],
    ["a cut signature", withHeader(HEADER_WEBHOOK_SIGNATURE, signed.headers[HEADER_WEBHOOK_SIGNATURE]!.slice(0, -4)), "invalid_header"],
    ["a body that is too long", { maxBodyBytes: 10 }, "body_too_large"],
    ["a stale webhook", { now: () => (at + 301) * 1000 }, "timestamp_too_old"],
    ["one from the future", { now: () => (at - 301) * 1000 }, "timestamp_in_future"],
    ["a broken clock", { now: () => NaN }, "timestamp_too_old"],
  ])("refuses %s", async (_name, over, reason) => {
    const seen = vi.fn(() => false);
    expect(await check({ ...over, seen })).toEqual({ valid: false, reason });
    // An unsigned request must not be able to use up an event ID.
    expect(seen).not.toHaveBeenCalled();
  });

  it("allows 300 seconds in both directions", async () => {
    for (const offset of [300, -300]) expect((await check({ now: () => (at + offset) * 1000 })).valid).toBe(true);
    expect(await check({ toleranceSeconds: 5, now: () => (at + 6) * 1000 })).toMatchObject({ reason: "timestamp_too_old" });
  });

  it("reports duplicates, and fails closed if it can't tell", async () => {
    const ids = new Set<string>();
    const seen = (id: string) => ids.has(id) || !ids.add(id);
    expect((await check({ seen })).valid).toBe(true);
    expect(await check({ seen })).toEqual({ valid: false, reason: "duplicate_event" });
    expect(await check({ seen: () => Promise.reject(new Error("down")) })).toEqual({ valid: false, reason: "duplicate_check_failed" });
    expect((await check({ seen: (() => undefined) as never })).valid).toBe(false);
  });

  it("doesn't accept a signature made for another purpose", async () => {
    const message = utf8ToBytes(`pq402-settlement-webhook-v1\0evt_1\0${at}\0${body}`);
    const forged = (context?: Uint8Array) => withHeader(HEADER_WEBHOOK_SIGNATURE, `v1=${bytesToBase64(signMlDsa65(message, key.secretKey, { context }))}`);
    expect(await check(forged())).toMatchObject({ reason: "invalid_signature" });
    expect(await check(forged(utf8ToBytes("pq402-archival-receipt")))).toMatchObject({ reason: "invalid_signature" });
    // The documented format, made by hand.
    expect(await check(forged(utf8ToBytes("pq402-settlement-webhook")))).toMatchObject({ valid: true });
  });

  it("throws when it is called wrongly", async () => {
    await expect(check({ body: { a: 1 } as never })).rejects.toThrow("must be the exact text or bytes");
    await expect(check({ publicKey: "AAAA" })).rejects.toThrow("ML-DSA-65");
    await expect(check({ publicKey: [] })).rejects.toThrow("trusted key");
    await expect(check({ toleranceSeconds: NaN })).rejects.toThrow("toleranceSeconds");
    expect(() => signSettlementWebhook({ body, secretKey: key.secretKey, eventId: "a b" })).toThrow("eventId");
    expect(() => signSettlementWebhook({ body, secretKey: key.secretKey, timestamp: 1.5 })).toThrow("timestamp");
  });

  it("makes a new event ID each time", () => {
    const ids = [1, 2].map(() => signSettlementWebhook({ body, secretKey: key.secretKey }).eventId);
    expect(ids[0]).toMatch(/^evt_[0-9a-f]{32}$/);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("fits in the headers of a Node.js server with default limits", async () => {
    expect(signed.headers[HEADER_WEBHOOK_SIGNATURE]).toHaveLength(4_415);
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => void check({ body: Buffer.concat(chunks), headers: req.headers }).then((result) => res.end(JSON.stringify(result))));
    }).listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, { method: "POST", headers: signed.headers, body });
      expect(await response.json()).toMatchObject({ valid: true, eventId: "evt_1" });
    } finally {
      server.close();
    }
  });
});
