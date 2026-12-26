import { createDecipheriv, createHash, hkdfSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  decodeKemPublicKey,
  decryptPaidResponse,
  encryptPaidResponse,
  generateKemKeypair,
  KEM_ENVELOPE_VERSION,
  MAX_ENCRYPTED_BODY_BYTES,
  type EncryptedResponse,
} from "../src/index.js";

const receiptId = "a1".repeat(32);
const otherReceipt = "b2".repeat(32);
const keys = generateKemKeypair(new Uint8Array(64).fill(7));
const seal = (body: Uint8Array | string = "paid", to = keys.publicKey) => encryptPaidResponse({ publicKey: to, receiptId, body });
const open = (envelope: EncryptedResponse, over: { secretKey?: Uint8Array; receiptId?: string } = {}) =>
  decryptPaidResponse({ secretKey: keys.secretKey, receiptId, envelope, ...over });
/** The field with one bit changed, still in valid base64. */
const flip = (envelope: EncryptedResponse, field: "kemCiphertext" | "iv" | "ciphertext", at: number): EncryptedResponse => {
  const bytes = base64ToBytes(envelope[field]);
  bytes[at < 0 ? bytes.length + at : at]! ^= 1;
  return { ...envelope, [field]: bytesToBase64(bytes) };
};
const code = (expected: string) => expect.objectContaining({ name: "ResponseEncryptionError", code: expected });

describe("round trip", () => {
  it.each([
    ["text", "paid"],
    ["nothing", ""],
    ["unicode", "Grüße, 支払い済み, 🔐, \u0000, \u{10FFFF}"],
    ["JSON", JSON.stringify({ ok: true, result: { slot: 7, note: "é" } })],
  ])("gives back %s", async (_, body) => {
    const envelope = await seal(body);
    expect(Object.keys(envelope)).toEqual(["v", "receiptId", "kemCiphertext", "iv", "ciphertext"]);
    expect([envelope.v, envelope.receiptId]).toEqual([KEM_ENVELOPE_VERSION, receiptId]);
    expect(base64ToBytes(envelope.kemCiphertext)).toHaveLength(1088);
    expect(base64ToBytes(envelope.iv)).toHaveLength(12);
    expect(base64ToBytes(envelope.ciphertext)).toHaveLength(Buffer.byteLength(body) + 16);
    expect(bytesToUtf8(await open(JSON.parse(JSON.stringify(envelope))))).toBe(body);
  });

  it("carries bytes up to the limit, and nothing over it", async () => {
    const body = new Uint8Array(MAX_ENCRYPTED_BODY_BYTES).fill(0xa5);
    const opened = await open(await seal(body));
    expect(Buffer.compare(opened, body)).toBe(0);
    await expect(seal(new Uint8Array(MAX_ENCRYPTED_BODY_BYTES + 1))).rejects.toEqual(code("body_too_large"));
    const long = bytesToBase64(new Uint8Array(MAX_ENCRYPTED_BODY_BYTES + 17));
    await expect(open({ ...(await seal()), ciphertext: long })).rejects.toEqual(code("invalid_envelope"));
  });

  it("uses a new secret and IV every time", async () => {
    const [a, b] = [await seal(), await seal()];
    for (const field of ["kemCiphertext", "iv", "ciphertext"] as const) expect(a[field]).not.toBe(b[field]);
  });

  it("makes the documented bytes: Node's own HKDF and AES-GCM open them", async () => {
    const { kemCiphertext, iv, ciphertext } = await seal("documented");
    const kem = base64ToBytes(kemCiphertext);
    const info = Buffer.concat([Buffer.from("aes-256-gcm"), createHash("sha256").update(kem).update(keys.publicKey).digest()]);
    const key = hkdfSync("sha256", ml_kem768.decapsulate(kem, keys.secretKey), "pq402-kem1", info, 32);
    const sealed = Buffer.from(ciphertext, "base64");
    const decipher = createDecipheriv("aes-256-gcm", Buffer.from(key), Buffer.from(iv, "base64"));
    decipher.setAAD(Buffer.concat([Buffer.from("pq402-kem1"), Buffer.from([0]), Buffer.from(receiptId)]));
    decipher.setAuthTag(sealed.subarray(-16));
    expect(Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]).toString()).toBe("documented");
  });
});

describe("refusals", () => {
  it("gives one answer for a wrong key, a changed envelope and a renamed receipt", async () => {
    const envelope = await seal();
    const attempts: Array<[string, () => Promise<Uint8Array>]> = [
      ["wrong key", () => open(envelope, { secretKey: generateKemKeypair().secretKey })],
      ["KEM ciphertext, start", () => open(flip(envelope, "kemCiphertext", 0))],
      ["KEM ciphertext, end", () => open(flip(envelope, "kemCiphertext", -1))],
      ["IV", () => open(flip(envelope, "iv", 0))],
      ["ciphertext", () => open(flip(envelope, "ciphertext", 0))],
      ["tag", () => open(flip(envelope, "ciphertext", -1))],
      ["renamed receipt", () => open({ ...envelope, receiptId: otherReceipt }, { receiptId: otherReceipt })],
      ["cut short", () => open({ ...envelope, ciphertext: bytesToBase64(base64ToBytes(envelope.ciphertext).slice(1)) })],
    ];
    const messages = new Set<string>();
    for (const [name, attempt] of attempts) {
      const error = await attempt().then(() => null, (caught: Error & { code: string }) => caught);
      expect(error, name).toEqual(code("decryption_failed"));
      messages.add(error!.message);
    }
    expect(messages.size).toBe(1);
  });

  it("refuses an envelope for another receipt", async () => {
    const envelope = await seal();
    await expect(open(envelope, { receiptId: otherReceipt })).rejects.toEqual(code("receipt_mismatch"));
    await expect(open({ ...envelope, receiptId: otherReceipt })).rejects.toEqual(code("receipt_mismatch"));
  });

  it("refuses malformed envelopes before using them", async () => {
    const good = await seal();
    const missing = { ...good, iv: undefined };
    delete missing.iv;
    const bad: unknown[] = [
      null, undefined, "text", [], {}, missing, { ...good, extra: 1 },
      { ...good, v: "pq402-kem2" }, { ...good, receiptId: 7 }, { ...good, receiptId: receiptId.toUpperCase() },
      { ...good, kemCiphertext: bytesToBase64(new Uint8Array(1087)) }, { ...good, kemCiphertext: bytesToBase64(new Uint8Array(1089)) },
      { ...good, iv: bytesToBase64(new Uint8Array(11)) }, { ...good, iv: bytesToBase64(new Uint8Array(16)) }, { ...good, iv: 12 },
      { ...good, iv: `${good.iv.slice(0, -1)}!` }, { ...good, iv: ` ${good.iv.slice(1)}` }, { ...good, iv: "-_-_-_-_-_-_-_-_" },
      { ...good, ciphertext: "" }, { ...good, ciphertext: bytesToBase64(new Uint8Array(15)) }, { ...good, ciphertext: [good.ciphertext] },
      // Decodes to the same bytes, but isn't the standard spelling.
      { ...good, ciphertext: good.ciphertext.replace(/=+$/, "") }, { ...good, ciphertext: `${good.ciphertext}\n\n\n\n` },
    ];
    for (const envelope of bad) await expect(open(envelope as EncryptedResponse), JSON.stringify(envelope)?.slice(0, 90)).rejects.toEqual(code("invalid_envelope"));
  });

  it("refuses bad secret keys, receipt IDs, bodies and seeds", async () => {
    const envelope = await seal();
    const damaged = keys.secretKey.slice();
    damaged[1200]! ^= 1;
    for (const secretKey of [damaged, new Uint8Array(2399), "key" as never]) await expect(open(envelope, { secretKey })).rejects.toEqual(code("invalid_kem_secret_key"));
    for (const id of ["", "a1", receiptId.toUpperCase(), `${receiptId}\n`, undefined as never]) {
      await expect(open(envelope, { receiptId: id })).rejects.toEqual(code("invalid_receipt_id"));
      await expect(encryptPaidResponse({ publicKey: keys.publicKey, receiptId: id, body: "" })).rejects.toEqual(code("invalid_receipt_id"));
    }
    await expect(seal({ ok: true } as never)).rejects.toEqual(code("invalid_body"));
    expect(() => generateKemKeypair(new Uint8Array(32))).toThrow(code("invalid_kem_seed"));
  });
});

describe("public keys", () => {
  it("come back from the header", () => {
    for (let i = 0; i < 20; i += 1) {
      const { publicKey } = generateKemKeypair();
      expect(decodeKemPublicKey(bytesToBase64(publicKey))).toEqual(publicKey);
    }
    expect(generateKemKeypair(new Uint8Array(64).fill(7))).toEqual(keys);
  });

  it("are refused with a wrong length, a wrong spelling or a coefficient of 3329 or more", async () => {
    const text = bytesToBase64(keys.publicKey);
    for (const value of ["", "AAAA", text.slice(4), `${text}AAAA`, ` ${text}`, text.replace(/=+$/, ""), text.replace(/^.{4}/, "!!!!"), undefined as never]) {
      expect(() => decodeKemPublicKey(value)).toThrow(code("invalid_kem_public_key"));
    }
    // 3329 is 0xd01. First coefficient, second one, and the last pair before the seed.
    for (const [at, bytes] of [[0, [0x01, 0x0d]], [1, [0x10, 0xd0]], [1150, [0xff, 0xff]]] as const) {
      const publicKey = keys.publicKey.slice();
      publicKey.set(bytes, at);
      expect(() => decodeKemPublicKey(bytesToBase64(publicKey))).toThrow(code("invalid_kem_public_key"));
      await expect(seal("", publicKey)).rejects.toEqual(code("invalid_kem_public_key"));
      expect(() => ml_kem768.encapsulate(publicKey)).toThrow();
    }
    // 3328, the largest coefficient, is fine.
    const largest = keys.publicKey.slice();
    largest.set([0x00, 0x0d], 0);
    largest[1]! |= keys.publicKey[1]! & 0xf0;
    expect(decodeKemPublicKey(bytesToBase64(largest))).toEqual(largest);
  });
});
