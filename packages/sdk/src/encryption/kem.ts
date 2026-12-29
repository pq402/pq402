import { sha256 } from "@noble/hashes/sha2.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { base64ToBytes, bytesToBase64, concatBytes, randomBytes, utf8ToBytes } from "../bytes.js";

/*
 * `pq402-kem1`: a response body encrypted to the ML-KEM-768 (FIPS 203) key that the payer sent with the payment.
 * `|` joins bytes, text is ASCII, and base64 is the standard alphabet with padding.
 *
 *   (sharedSecret, kemCiphertext) = ML-KEM-768.Encaps(publicKey)              32 and 1,088 bytes
 *   key = HKDF-SHA256(ikm  = sharedSecret,                                    32 bytes
 *                     salt = "pq402-kem1",                                    10 bytes
 *                     info = "aes-256-gcm" | SHA-256(kemCiphertext | publicKey))   11 + 32 bytes
 *   iv  = 12 random bytes
 *   aad = "pq402-kem1" | 0x00 | receiptId                                     10 + 1 + 64 bytes
 *   ciphertext = AES-256-GCM(key, iv, aad, body)                              the body's length + a 16-byte tag at the end
 *
 * receiptId is the `hash` of the signed receipt: 64 lowercase hex characters. The envelope is JSON with exactly these
 * fields: { v: "pq402-kem1", receiptId, kemCiphertext, iv, ciphertext }, the last three in base64.
 * Anyone with the public key can make an envelope, so it doesn't prove who encrypted the body.
 */
export const KEM_ENVELOPE_VERSION = "pq402-kem1";
export const HEADER_PQ402_KEM_PUBLIC_KEY = "X-PQ402-KEM-Public-Key";
export const ML_KEM768_PUBLIC_KEY_LEN = 1184;
export const ML_KEM768_SECRET_KEY_LEN = 2400;
export const ML_KEM768_CIPHERTEXT_LEN = 1088;
/** The largest body that either side accepts: 16 MiB. */
export const MAX_ENCRYPTED_BODY_BYTES = 16 * 1024 * 1024;

const IV_LEN = 12;
const TAG_LEN = 16;
const FIELDS = ["v", "receiptId", "kemCiphertext", "iv", "ciphertext"] as const;

export interface KemKeypair {
  /** 1,184 bytes. Send it in base64 as `X-PQ402-KEM-Public-Key`. */
  publicKey: Uint8Array;
  /** 2,400 bytes. */
  secretKey: Uint8Array;
}

export interface EncryptedResponse {
  v: typeof KEM_ENVELOPE_VERSION;
  receiptId: string;
  kemCiphertext: string;
  iv: string;
  ciphertext: string;
}

export type ResponseEncryptionErrorCode =
  | "invalid_kem_seed"
  | "invalid_kem_public_key"
  | "invalid_kem_secret_key"
  | "invalid_receipt_id"
  | "invalid_body"
  | "body_too_large"
  | "invalid_envelope"
  | "receipt_mismatch"
  | "decryption_failed"
  | "webcrypto_unavailable";

export class ResponseEncryptionError extends Error {
  constructor(readonly code: ResponseEncryptionErrorCode, message: string) {
    super(message);
    this.name = "ResponseEncryptionError";
  }
}

const fail = (code: ResponseEncryptionErrorCode, message: string) => new ResponseEncryptionError(code, message);

/** A new key pair, best used for one request. A 64-byte `seed` (FIPS 203's d and z) gives the same pair every time. */
export function generateKemKeypair(seed?: Uint8Array): KemKeypair {
  if (seed !== undefined && !isBytes(seed, 64)) throw fail("invalid_kem_seed", "An ML-KEM-768 seed must be 64 bytes");
  const { publicKey, secretKey } = ml_kem768.keygen(seed);
  return { publicKey, secretKey };
}

/** Reads the header's value, and makes the checks of FIPS 203, section 7.2: the length, and every coefficient below 3329. */
export function decodeKemPublicKey(value: string): Uint8Array {
  const publicKey = strictBase64(value, ML_KEM768_PUBLIC_KEY_LEN, ML_KEM768_PUBLIC_KEY_LEN);
  if (!publicKey) throw fail("invalid_kem_public_key", "Expected an ML-KEM-768 public key: 1,184 bytes in base64");
  assertKemPublicKey(publicKey);
  return publicKey;
}

/** Text is encrypted as UTF-8. Only the holder of the matching secret key can read the body, and only for this receipt. */
export async function encryptPaidResponse({
  publicKey,
  receiptId,
  body,
}: {
  publicKey: Uint8Array;
  /** The signed receipt's `hash`. */
  receiptId: string;
  body: Uint8Array | string;
}): Promise<EncryptedResponse> {
  assertKemPublicKey(publicKey);
  assertReceiptId(receiptId);
  const plaintext = typeof body === "string" ? utf8ToBytes(body) : body;
  if (!isBytes(plaintext)) throw fail("invalid_body", "The body must be text or bytes");
  if (plaintext.length > MAX_ENCRYPTED_BODY_BYTES) throw fail("body_too_large", "The body is larger than 16 MiB");
  const { subtle } = webCrypto();

  const { cipherText: kemCiphertext, sharedSecret } = ml_kem768.encapsulate(publicKey);
  const key = await aesKey(sharedSecret, kemCiphertext, publicKey, "encrypt");
  const iv = randomBytes(IV_LEN);
  const ciphertext = await subtle.encrypt(gcm(iv, receiptId), key, plaintext as BufferSource);
  return {
    v: KEM_ENVELOPE_VERSION,
    receiptId,
    kemCiphertext: bytesToBase64(kemCiphertext),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
  };
}

/**
 * The decrypted body. `receiptId` is the `hash` of the receipt you checked, not the one the envelope names.
 * An envelope that names another receipt gives `receipt_mismatch`. A wrong key and a changed envelope both give `decryption_failed`.
 */
export async function decryptPaidResponse({
  secretKey,
  receiptId,
  envelope,
}: {
  secretKey: Uint8Array;
  receiptId: string;
  /** Straight from the response: every field is checked here. */
  envelope: EncryptedResponse;
}): Promise<Uint8Array> {
  if (!isBytes(secretKey, ML_KEM768_SECRET_KEY_LEN)) throw badSecretKey();
  assertReceiptId(receiptId);
  const { kemCiphertext, iv, ciphertext } = readEnvelope(envelope);
  if (envelope.receiptId !== receiptId) throw fail("receipt_mismatch", "The envelope names another receipt");
  const { subtle } = webCrypto();

  let sharedSecret: Uint8Array;
  // Fails only when the key's own hash is wrong. For another key's ciphertext, ML-KEM returns a random secret and AES-GCM fails.
  try { sharedSecret = ml_kem768.decapsulate(kemCiphertext, secretKey); } catch { throw badSecretKey(); }
  const key = await aesKey(sharedSecret, kemCiphertext, ml_kem768.getPublicKey(secretKey), "decrypt");
  try {
    return new Uint8Array(await subtle.decrypt(gcm(iv, receiptId), key, ciphertext as BufferSource));
  } catch {
    throw fail("decryption_failed", "The response could not be decrypted");
  }
}

const badSecretKey = () => fail("invalid_kem_secret_key", "Expected a 2,400-byte ML-KEM-768 secret key");

const gcm = (iv: Uint8Array, receiptId: string) => ({
  name: "AES-GCM",
  iv: iv as BufferSource,
  additionalData: utf8ToBytes(`${KEM_ENVELOPE_VERSION}\0${receiptId}`) as BufferSource,
  tagLength: TAG_LEN * 8,
});

/** Wipes the shared secret. The AES key never leaves Web Crypto. */
async function aesKey(sharedSecret: Uint8Array, kemCiphertext: Uint8Array, publicKey: Uint8Array, use: "encrypt" | "decrypt") {
  const info = concatBytes(utf8ToBytes("aes-256-gcm"), sha256(concatBytes(kemCiphertext, publicKey)));
  const salt = utf8ToBytes(KEM_ENVELOPE_VERSION);
  const { subtle } = webCrypto();
  try {
    const secret = await subtle.importKey("raw", sharedSecret as BufferSource, "HKDF", false, ["deriveKey"]);
    return await subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: salt as BufferSource, info: info as BufferSource }, secret, { name: "AES-GCM", length: 256 }, false, [use]);
  } finally {
    sharedSecret.fill(0);
  }
}

/** Browsers leave out `subtle` on pages that aren't served over HTTPS or from localhost. */
function webCrypto(): Crypto {
  if (!globalThis.crypto?.subtle) throw fail("webcrypto_unavailable", "Web Crypto needs HTTPS or localhost");
  return globalThis.crypto;
}

function isBytes(value: unknown, length?: number): value is Uint8Array {
  return value instanceof Uint8Array && (length === undefined || value.length === length);
}

function assertKemPublicKey(publicKey: Uint8Array): void {
  let valid = isBytes(publicKey, ML_KEM768_PUBLIC_KEY_LEN);
  // The last 32 bytes are a seed. Before it, every 3 bytes hold two 12-bit coefficients.
  for (let i = 0; valid && i < ML_KEM768_PUBLIC_KEY_LEN - 32; i += 3) {
    const middle = publicKey[i + 1]!;
    valid = (publicKey[i]! | ((middle & 15) << 8)) < 3329 && ((middle >> 4) | (publicKey[i + 2]! << 4)) < 3329;
  }
  if (!valid) throw fail("invalid_kem_public_key", "This is not a valid ML-KEM-768 public key");
}

function assertReceiptId(receiptId: string): void {
  if (typeof receiptId !== "string" || !/^[0-9a-f]{64}$/.test(receiptId)) {
    throw fail("invalid_receipt_id", "A receipt ID is the receipt's hash: 64 lowercase hex characters");
  }
}

function readEnvelope(envelope: unknown): { kemCiphertext: Uint8Array; iv: Uint8Array; ciphertext: Uint8Array } {
  const fields = (typeof envelope === "object" && envelope !== null ? envelope : {}) as Record<string, unknown>;
  const kemCiphertext = strictBase64(fields.kemCiphertext, ML_KEM768_CIPHERTEXT_LEN, ML_KEM768_CIPHERTEXT_LEN);
  const iv = strictBase64(fields.iv, IV_LEN, IV_LEN);
  const ciphertext = strictBase64(fields.ciphertext, TAG_LEN, MAX_ENCRYPTED_BODY_BYTES + TAG_LEN);
  const known = Object.keys(fields).length === FIELDS.length && FIELDS.every((name) => Object.hasOwn(fields, name));
  const named = typeof fields.receiptId === "string" && /^[0-9a-f]{64}$/.test(fields.receiptId);
  if (!known || !named || fields.v !== KEM_ENVELOPE_VERSION || !kemCiphertext || !iv || !ciphertext) {
    throw fail("invalid_envelope", `This is not a valid ${KEM_ENVELOPE_VERSION} envelope`);
  }
  return { kemCiphertext, iv, ciphertext };
}

/** Null unless the text is the one standard way to write between `min` and `max` bytes. */
function strictBase64(value: unknown, min: number, max: number): Uint8Array | null {
  if (typeof value !== "string" || value.length % 4 !== 0 || value.length > Math.ceil(max / 3) * 4) return null;
  try {
    const bytes = base64ToBytes(value);
    return bytes.length >= min && bytes.length <= max && bytesToBase64(bytes) === value ? bytes : null;
  } catch {
    return null;
  }
}
