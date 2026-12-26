import { base64ToBytes, bytesToBase64, bytesToHex, concatBytes, randomBytes, utf8ToBytes } from "../bytes.js";
import { ML_DSA65_PUBLIC_KEY_LEN, ML_DSA65_SIGNATURE_LEN, WEBHOOK_CONTEXT, WEBHOOK_DOMAIN } from "../constants.js";
import { signMlDsa65, verifyMlDsa65 } from "../crypto/mldsa.js";

/** Helpers for webhooks between your own servers. PQ402's hosted facilitator doesn't send any. */
export const HEADER_WEBHOOK_ID = "PQ402-WEBHOOK-ID";
export const HEADER_WEBHOOK_TIMESTAMP = "PQ402-WEBHOOK-TIMESTAMP";
/** `v1=` and the base64 of an ML-DSA-65 signature: 4,415 characters. */
export const HEADER_WEBHOOK_SIGNATURE = "PQ402-WEBHOOK-SIGNATURE";

const DEFAULT_TOLERANCE_SECONDS = 300;
const DEFAULT_MAX_BODY_BYTES = 1_048_576;
const EVENT_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const SIGNATURE = /^v1=([A-Za-z0-9+/]{4412})$/;

/** Neither the ID nor the timestamp can hold a zero byte, so no two messages have the same bytes. */
function webhookBytes(eventId: string, timestamp: string, body: Uint8Array): Uint8Array {
  return concatBytes(utf8ToBytes(`${WEBHOOK_DOMAIN}\0${eventId}\0${timestamp}\0`), body);
}

function rawBody(body: string | Uint8Array): Uint8Array {
  if (typeof body === "string") return utf8ToBytes(body);
  if (body instanceof Uint8Array) return body;
  throw new TypeError("The webhook body must be the exact text or bytes that are sent, not a parsed object");
}

export interface SignSettlementWebhookInput {
  /** Exactly what is sent. Send this same value: JSON that is encoded again can differ. */
  body: string | Uint8Array;
  /** The sender's ML-DSA-65 secret key. */
  secretKey: Uint8Array;
  /** Up to 128 letters, digits or `._:-`. Keep it when you send an event again, so receivers can drop duplicates. */
  eventId?: string;
  /** In Unix seconds. Defaults to now. */
  timestamp?: number;
}

export interface SignedWebhook {
  eventId: string;
  timestamp: number;
  /** Add these to the request. */
  headers: Record<string, string>;
}

/** Signs the body, event ID and time with ML-DSA-65. */
export function signSettlementWebhook(input: SignSettlementWebhookInput): SignedWebhook {
  const { eventId = `evt_${bytesToHex(randomBytes(16))}`, timestamp = Math.floor(Date.now() / 1000) } = input;
  if (!EVENT_ID.test(eventId)) throw new Error("eventId must be 1 to 128 letters, digits or ._:-");
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) throw new Error("timestamp must be whole Unix seconds");
  const signature = signMlDsa65(webhookBytes(eventId, String(timestamp), rawBody(input.body)), input.secretKey, { context: WEBHOOK_CONTEXT });
  return {
    eventId,
    timestamp,
    headers: {
      [HEADER_WEBHOOK_ID]: eventId,
      [HEADER_WEBHOOK_TIMESTAMP]: String(timestamp),
      [HEADER_WEBHOOK_SIGNATURE]: `v1=${bytesToBase64(signature)}`,
    },
  };
}

export type WebhookProblem =
  | "body_too_large"
  | "missing_header"
  | "invalid_header"
  | "timestamp_too_old"
  | "timestamp_in_future"
  | "invalid_signature"
  | "duplicate_event"
  | "duplicate_check_failed";

export type WebhookVerification =
  | { valid: true; eventId: string; timestamp: number }
  | { valid: false; reason: WebhookProblem };

export interface VerifySettlementWebhookInput {
  /** The raw request body, before any JSON parser. */
  body: string | Uint8Array;
  headers: Headers | Record<string, string | string[] | undefined>;
  /** The sender's ML-DSA-65 key as bytes or base64, from your configuration and never from the request. Several, while keys change. */
  publicKey: Uint8Array | string | Array<Uint8Array | string>;
  /** How far the timestamp may be from now, in either direction. Defaults to 300. */
  toleranceSeconds?: number;
  maxBodyBytes?: number;
  /** In milliseconds. */
  now?: () => number;
  /**
   * Whether this event was already received. Called only after the signature has passed. Record and check the ID in
   * one atomic step, and keep it for longer than twice the tolerance.
   */
  seen?: (eventId: string, timestamp: number) => boolean | Promise<boolean>;
}

/** Checks a webhook. Throws only if it is called wrongly, for example with a malformed key. */
export async function verifySettlementWebhook(input: VerifySettlementWebhookInput): Promise<WebhookVerification> {
  const fail = (reason: WebhookProblem): WebhookVerification => ({ valid: false, reason });
  const keys = (Array.isArray(input.publicKey) ? input.publicKey : [input.publicKey]).map(trustedKey);
  if (keys.length === 0) throw new Error("publicKey needs at least one trusted key");
  const tolerance = input.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  if (!Number.isFinite(tolerance) || tolerance < 0) throw new Error("toleranceSeconds must be zero or more");
  const body = rawBody(input.body);
  if (body.length > (input.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES)) return fail("body_too_large");

  const names = [HEADER_WEBHOOK_ID, HEADER_WEBHOOK_TIMESTAMP, HEADER_WEBHOOK_SIGNATURE];
  const [eventId, time, encoded] = names.map((name) => readHeader(input.headers, name)) as [string | null, string | null, string | null];
  if (eventId === null || time === null || encoded === null) return fail("missing_header");
  const match = SIGNATURE.exec(encoded);
  if (!EVENT_ID.test(eventId) || !/^(0|[1-9]\d{0,14})$/.test(time) || !match) return fail("invalid_header");
  const signature = base64ToBytes(match[1]!);
  if (signature.length !== ML_DSA65_SIGNATURE_LEN) return fail("invalid_header");

  const timestamp = Number(time);
  const age = (input.now ?? Date.now)() / 1000 - timestamp;
  // Written so that a clock that isn't a number is refused too.
  if (!(age <= tolerance)) return fail("timestamp_too_old");
  if (!(age >= -tolerance)) return fail("timestamp_in_future");

  const message = webhookBytes(eventId, time, body);
  if (!keys.some((key) => verifyMlDsa65(signature, message, key, { context: WEBHOOK_CONTEXT }))) return fail("invalid_signature");
  if (input.seen) {
    try {
      if ((await input.seen(eventId, timestamp)) !== false) return fail("duplicate_event");
    } catch {
      return fail("duplicate_check_failed");
    }
  }
  return { valid: true, eventId, timestamp };
}

function trustedKey(key: Uint8Array | string): Uint8Array {
  const bytes = typeof key === "string" ? base64ToBytes(key) : key;
  if (!(bytes instanceof Uint8Array) || bytes.length !== ML_DSA65_PUBLIC_KEY_LEN) throw new Error("publicKey must be an ML-DSA-65 public key");
  return bytes;
}

/** Null if it is absent. A repeated header has a comma, which none of the formats allow. */
function readHeader(headers: VerifySettlementWebhookInput["headers"], name: string): string | null {
  if (typeof (headers as Headers).get === "function") return (headers as Headers).get(name);
  const values = Object.entries(headers as Record<string, string | string[] | undefined>).flatMap(([key, value]) =>
    key.toLowerCase() === name.toLowerCase() && value !== undefined ? value : [],
  );
  return values.length === 0 ? null : values.join(", ");
}
