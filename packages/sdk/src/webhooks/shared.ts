import { base64ToBytes, utf8ToBytes } from "../bytes.js";
import { ML_DSA65_PUBLIC_KEY_LEN } from "../constants.js";

export const DEFAULT_TOLERANCE_SECONDS = 300;
export const DEFAULT_MAX_BODY_BYTES = 1_048_576;
export const EVENT_ID = /^[A-Za-z0-9._:-]{1,128}$/;
export const SIGNATURE = /^v1=([A-Za-z0-9+/]{4412})$/;

export function rawBytes(body: string | Uint8Array): Uint8Array {
  if (typeof body === "string") return utf8ToBytes(body);
  if (body instanceof Uint8Array) return body;
  throw new TypeError("The webhook body must be the exact text or bytes that are sent, not a parsed object");
}

export function trustedKey(key: Uint8Array | string): Uint8Array {
  const bytes = typeof key === "string" ? base64ToBytes(key) : key;
  if (!(bytes instanceof Uint8Array) || bytes.length !== ML_DSA65_PUBLIC_KEY_LEN) throw new Error("publicKey must be an ML-DSA-65 public key");
  return bytes;
}
