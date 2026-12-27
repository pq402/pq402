import { base64ToBytes, bytesToBase64, bytesToUtf8, concatBytes, utf8ToBytes } from "../bytes.js";
import { receiptKeyFingerprint } from "../bridge/trust.js";
import { ML_DSA65_SIGNATURE_LEN, PQ402_WEBHOOK_CONTEXT, PQ402_WEBHOOK_DOMAIN } from "../constants.js";
import { mlDsa65PublicKeyFromSecret, signMlDsa65, verifyMlDsa65 } from "../crypto/mldsa.js";
import type { SignedWebhook } from "./index.js";
import { DEFAULT_MAX_BODY_BYTES, DEFAULT_TOLERANCE_SECONDS, EVENT_ID, rawBytes, SIGNATURE, trustedKey } from "./shared.js";

/**
 * The same webhook with everything in its body, so that a receiver needs only the text, two headers and the sender's key.
 * PQ402 Pay sends these headers next to the `PQ402-WEBHOOK-*` ones. Either set is enough.
 */
/** `v1=` and the base64 of an ML-DSA-65 signature: 4,415 characters. */
export const HEADER_PQ402_SIGNATURE = "X-PQ402-Signature";
/** `webhookKeyId` of the key that signed. A hint for choosing among your trusted keys, and never a reason to trust one. */
export const HEADER_PQ402_KEY_ID = "X-PQ402-Key-Id";
/** Unix seconds. */
export const HEADER_PQ402_TIMESTAMP = "X-PQ402-Timestamp";

/** How far ahead the sender's clock may be. */
const MAX_FUTURE_SECONDS = 60;

/** The first 32 hex characters of `receiptKeyFingerprint`, which is the BLAKE3 hash of an ML-DSA-65 public key. */
export function webhookKeyId(publicKey: Uint8Array | string): string {
  return receiptKeyFingerprint(trustedKey(publicKey)).slice(0, 32);
}

/** Neither the key ID nor the timestamp can hold a zero byte, so no two messages have the same bytes. */
function messageBytes(keyId: string, timestamp: string, body: Uint8Array): Uint8Array {
  return concatBytes(utf8ToBytes(`${PQ402_WEBHOOK_DOMAIN}\0${keyId}\0${timestamp}\0`), body);
}

/** Null unless the body is a JSON object with an `eventId`. */
function eventIdOf(body: Uint8Array): string | null {
  try {
    const event = JSON.parse(bytesToUtf8(body)) as { eventId?: unknown } | null;
    const id = event?.eventId;
    return typeof id === "string" && EVENT_ID.test(id) ? id : null;
  } catch {
    return null;
  }
}

export interface SignPQ402WebhookInput {
  /** Exactly what is sent: JSON with an `eventId` of up to 128 letters, digits or `._:-`, which stays the same when it is sent again. */
  rawBody: string | Uint8Array;
  /** The sender's ML-DSA-65 secret key. */
  secretKey: Uint8Array;
  /** In Unix seconds. Defaults to now. */
  timestamp?: number;
}

/** Signs the raw body, the time and the key's ID with ML-DSA-65. Send `headers` with it. */
export function signPQ402Webhook({ rawBody, secretKey, timestamp = Math.floor(Date.now() / 1000) }: SignPQ402WebhookInput): SignedWebhook {
  const body = rawBytes(rawBody);
  const eventId = eventIdOf(body);
  if (eventId === null) throw new Error("rawBody must be a JSON object with an eventId of 1 to 128 letters, digits or ._:-");
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) throw new Error("timestamp must be whole Unix seconds");
  const keyId = webhookKeyId(mlDsa65PublicKeyFromSecret(secretKey));
  const signature = signMlDsa65(messageBytes(keyId, String(timestamp), body), secretKey, { context: PQ402_WEBHOOK_CONTEXT });
  return {
    eventId,
    timestamp,
    headers: { [HEADER_PQ402_SIGNATURE]: `v1=${bytesToBase64(signature)}`, [HEADER_PQ402_KEY_ID]: keyId, [HEADER_PQ402_TIMESTAMP]: String(timestamp) },
  };
}

export type PQ402WebhookProblem =
  | "body_too_large"
  | "missing_header"
  | "invalid_header"
  | "timestamp_too_old"
  | "timestamp_in_future"
  | "invalid_signature"
  | "invalid_body"
  | "duplicate_event"
  | "duplicate_check_failed";

export type PQ402WebhookVerification =
  | { valid: true; eventId: string; timestamp: number }
  | { valid: false; reason: PQ402WebhookProblem };

export interface VerifyPQ402WebhookInput {
  /** The raw request body, before any JSON parser. */
  rawBody: string | Uint8Array;
  /** The `X-PQ402-Signature` header. */
  signature: string | null | undefined;
  /** The `X-PQ402-Timestamp` header. */
  timestamp: string | number | null | undefined;
  /** The sender's ML-DSA-65 key as bytes or base64, from your configuration and never from the request. Several, while keys change. */
  publicKey: Uint8Array | string | Array<Uint8Array | string>;
  /** The oldest signature to accept, in seconds. Defaults to 300. A timestamp more than 60 seconds ahead is always refused. */
  maxAgeSec?: number;
  maxBodyBytes?: number;
  /** In milliseconds. */
  now?: () => number;
  /**
   * Whether this event was already received. Without it, a request can be replayed until it is too old. Called only after
   * the signature has passed. Record and check the ID in one atomic step. PQ402 may send an event again much later, with a new
   * signature, so keep the IDs for good.
   */
  seen?: (eventId: string, timestamp: number) => boolean | Promise<boolean>;
}

/** Checks a webhook. Nothing in the request makes it throw. It throws if it is called wrongly, for example with a malformed key. */
export async function verifyPQ402Webhook(input: VerifyPQ402WebhookInput): Promise<PQ402WebhookVerification> {
  const fail = (reason: PQ402WebhookProblem): PQ402WebhookVerification => ({ valid: false, reason });
  const keys = (Array.isArray(input.publicKey) ? input.publicKey : [input.publicKey]).map(trustedKey);
  if (keys.length === 0) throw new Error("publicKey needs at least one trusted key");
  const maxAge = input.maxAgeSec ?? DEFAULT_TOLERANCE_SECONDS;
  if (!Number.isFinite(maxAge) || maxAge < 0) throw new Error("maxAgeSec must be zero or more");
  const body = rawBytes(input.rawBody);
  if (body.length > (input.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES)) return fail("body_too_large");

  const { signature: encoded } = input;
  if (encoded === null || encoded === undefined || input.timestamp === null || input.timestamp === undefined) return fail("missing_header");
  const time = String(input.timestamp);
  const match = typeof encoded === "string" ? SIGNATURE.exec(encoded) : null;
  if (!/^(0|[1-9]\d{0,14})$/.test(time) || !match) return fail("invalid_header");
  const signature = base64ToBytes(match[1]!);
  if (signature.length !== ML_DSA65_SIGNATURE_LEN) return fail("invalid_header");

  const timestamp = Number(time);
  const age = (input.now ?? Date.now)() / 1000 - timestamp;
  // Written so that a clock that isn't a number is refused too.
  if (!(age <= maxAge)) return fail("timestamp_too_old");
  if (!(age >= -MAX_FUTURE_SECONDS)) return fail("timestamp_in_future");

  if (!keys.some((key) => verifyMlDsa65(signature, messageBytes(webhookKeyId(key), time, body), key, { context: PQ402_WEBHOOK_CONTEXT }))) return fail("invalid_signature");
  const eventId = eventIdOf(body);
  if (eventId === null) return fail("invalid_body");
  if (input.seen) {
    try {
      if ((await input.seen(eventId, timestamp)) !== false) return fail("duplicate_event");
    } catch {
      return fail("duplicate_check_failed");
    }
  }
  return { valid: true, eventId, timestamp };
}
