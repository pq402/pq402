import { canonicalBytes } from "../bridge/canonical.js";
import { base64ToBytes, bytesToBase64, bytesToHex, bytesToUtf8, concatBytes, randomBytes, utf8ToBytes } from "../bytes.js";
import { sha256Hash } from "../crypto/hash.js";
import { decryptPaidResponse, generateKemKeypair, ResponseEncryptionError, type EncryptedResponse, type KemKeypair } from "../encryption/kem.js";
import { isDigest } from "./order.js";
import { verifyCheckoutReceipt, type CheckoutReceiptProblem } from "./receipt.js";
import type { CheckoutOrder, Fulfillment, FulfillmentDocument, UnlockKey } from "./types.js";

/*
 * Instant access. The buyer makes an ML-KEM-768 key before paying. The order names its hash, so the order's digest, the
 * authorization and the receipt do too, and what the seller stored is only ever released encrypted to that key.
 */
const KEY_DOMAIN = "pq402-checkout-fulfillment-key-v1\0";
const UNLOCK_KEY_VERSION = "pq402-unlock-key-v1";

/** `fulfillmentKey` of an order: SHA-256 of a domain, a zero byte and the 1,184 bytes of the ML-KEM-768 public key, as hex. */
export const fulfillmentKeyHash = (publicKey: Uint8Array): string => bytesToHex(sha256Hash(concatBytes(utf8ToBytes(KEY_DOMAIN), publicKey)));

/** `fulfillmentCommitment` of an order: SHA-256 of a domain, a zero byte and the document's canonical JSON, as hex. The salt in it keeps a short value from being guessed. */
export const fulfillmentCommitment = (document: FulfillmentDocument): string => bytesToHex(sha256Hash(canonicalBytes("pq402-checkout-fulfillment-v1", document)));

/** A new key for one purchase. It is a secret: whoever has it can read what the purchase unlocks. Save it before you pay. */
export function createUnlockKey(checkoutId: string): UnlockKey {
  const seed = randomBytes(64);
  return { v: UNLOCK_KEY_VERSION, checkoutId, fulfillmentKey: fulfillmentKeyHash(generateKemKeypair(seed).publicKey), seed: bytesToBase64(seed) };
}

/** The ML-KEM-768 key pair of an unlock key. Takes untrusted JSON, and throws unless it is a whole one. */
export function unlockKeyPair(key: UnlockKey): KemKeypair {
  if (key?.v === UNLOCK_KEY_VERSION && typeof key.seed === "string" && key.seed.length === 88) {
    try {
      const pair = generateKemKeypair(base64ToBytes(key.seed));
      if (fulfillmentKeyHash(pair.publicKey) === key.fulfillmentKey) return pair;
    } catch {
      // Reported below.
    }
  }
  throw new Error("This is not a PQ402 unlock key");
}

/** Whether an address can be shown as a link: HTTPS, and no user name or password in it. */
export function isFulfillmentUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const { protocol, username, password } = new URL(value);
  return protocol === "https:" && !username && !password;
}

function readDocument(body: Uint8Array, commitment: string | undefined): Fulfillment | null {
  let document: FulfillmentDocument;
  try {
    document = JSON.parse(bytesToUtf8(body)) as FulfillmentDocument;
    if (typeof document !== "object" || document === null || fulfillmentCommitment(document) !== commitment) return null;
  } catch {
    return null;
  }
  const { v, kind, label, value, salt } = document;
  const isLink = kind === "url" || kind === "invite";
  const whole = v === 1 && (isLink || kind === "license" || kind === "text") && (label === null || typeof label === "string") && typeof value === "string" && isDigest(salt);
  return whole && (!isLink || isFulfillmentUrl(value)) ? { kind, label, value } : null;
}

export type UnlockProblem = CheckoutReceiptProblem | "no_fulfillment" | "wrong_unlock_key" | "invalid_envelope" | "decryption_failed" | "fulfillment_mismatch";

/**
 * Opens what a purchase unlocks, on the buyer's device. It checks the receipt, that the order names this key, and that the
 * value is the one that the order committed to. Takes untrusted JSON. `publicKey` is as for `verifyCheckoutReceipt`.
 *
 * The value is the seller's own text. PQ402 hasn't checked it, so treat it as data, and a link as one from a stranger.
 */
export async function unlockFulfillment(
  input: { order: unknown; receipt: unknown; envelope: unknown; unlockKey: UnlockKey },
  publicKey?: Uint8Array | string,
): Promise<{ unlocked: true; fulfillment: Fulfillment } | { unlocked: false; reason: UnlockProblem }> {
  const fail = (reason: UnlockProblem) => ({ unlocked: false as const, reason });
  const checked = verifyCheckoutReceipt(input, publicKey);
  if (!checked.valid) return fail(checked.reason);
  const order = input.order as CheckoutOrder;
  if (order.fulfillmentKey === undefined) return fail("no_fulfillment");
  const { secretKey } = unlockKeyPair(input.unlockKey);
  if (input.unlockKey.fulfillmentKey !== order.fulfillmentKey) return fail("wrong_unlock_key");
  try {
    const body = await decryptPaidResponse({ secretKey, receiptId: (input.receipt as { hash: string }).hash, envelope: input.envelope as EncryptedResponse });
    const fulfillment = readDocument(body, order.fulfillmentCommitment);
    return fulfillment ? { unlocked: true, fulfillment } : fail("fulfillment_mismatch");
  } catch (error) {
    if (!(error instanceof ResponseEncryptionError) || error.code === "webcrypto_unavailable") throw error;
    return fail(error.code === "decryption_failed" ? "decryption_failed" : "invalid_envelope");
  }
}
