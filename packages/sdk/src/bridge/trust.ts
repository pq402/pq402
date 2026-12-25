import { base64ToBytes, bytesToHex } from "../bytes.js";
import { ML_DSA65_PUBLIC_KEY_LEN } from "../constants.js";
import { blake3Hash } from "../crypto/hash.js";

/**
 * The BLAKE3 hash of the hosted facilitator's ML-DSA-65 receipt key, so receipts can be checked offline.
 * To compute it again, base64-decode `receiptPublicKey` from https://pq402.com/api/v1/status
 * and hash the 1,952 bytes. `pq402 status` prints the same value for the live key.
 */
export const HOSTED_RECEIPT_KEY = "f127eaf78b1c22abe815c11d4280ad2aea633c1f628990488edae0f69f766ec5";

/** BLAKE3 hash of a receipt key, as hex. */
export function receiptKeyFingerprint(publicKey: string | Uint8Array): string {
  return bytesToHex(blake3Hash(typeof publicKey === "string" ? base64ToBytes(publicKey) : publicKey));
}

/** Returns null unless `value` is base64 of an ML-DSA-65 public key. */
export function decodeReceiptKey(value: unknown): Uint8Array | null {
  if (typeof value !== "string") return null;
  try {
    const bytes = base64ToBytes(value);
    return bytes.length === ML_DSA65_PUBLIC_KEY_LEN ? bytes : null;
  } catch {
    return null;
  }
}
