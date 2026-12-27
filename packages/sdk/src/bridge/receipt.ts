import { base64ToBytes, bytesToBase64 } from "../bytes.js";
import { BRIDGE_RECEIPT_DOMAIN, RECEIPT_CONTEXT } from "../constants.js";
import { signMlDsa65, verifyMlDsa65, type MlDsaKeypair } from "../crypto/mldsa.js";
import type { SplitPayment } from "../checkout/types.js";
import type { QavviVerdict } from "../qavvi/verdict.js";
import { canonicalBytes, canonicalHashHex } from "./canonical.js";

export interface DeliveryReceiptFields {
  mode: string;
  network: string;
  transaction: string;
  payer: string;
  payTo: string;
  amount: string;
  asset: string;
  resource: string;
  settledAt: string;
  authorizationHash?: string;
  /**
   * The payer's authorization names this review digest. The facilitator copies it and doesn't check the review.
   * Absent without one.
   */
  qavviCapsuleReview?: string;
  /**
   * What that review said, from the payer's authorization. The facilitator checked that it fits the payment and the exact
   * transaction, and never saw the review. See `checkQavviVerdict`.
   */
  qavviVerdict?: QavviVerdict;
  /** Everyone who was paid, if there were several. `payTo` is the first of them and `amount` is the total. */
  splits?: SplitPayment[];
  /** Digest of the checkout order that was paid for. See `orderDigest`. Absent without one. */
  order?: string;
  /**
   * Bridge Mode only, and only if the payer's authorization names it. The facilitator compared it with the bytes of the
   * finalized transaction. See `digestBridgeTransaction`.
   */
  transactionDigest?: string;
  /** SHA-256 of the finalized transaction's message, exactly as it was signed. Goes with `transactionDigest`. */
  messageSha256?: string;
  /** BLAKE3 of the same bytes. */
  messageBlake3?: string;
}

export interface SignedDeliveryReceipt {
  fields: DeliveryReceiptFields;
  signature: string;
  publicKey: string;
  hash: string;
}

export function deliveryReceiptBytes(fields: DeliveryReceiptFields): Uint8Array {
  return canonicalBytes(BRIDGE_RECEIPT_DOMAIN, fields);
}

export function signDeliveryReceipt(
  fields: DeliveryReceiptFields,
  facilitator: MlDsaKeypair,
  options?: { deterministic?: boolean },
): SignedDeliveryReceipt {
  const message = deliveryReceiptBytes(fields);
  const signature = signMlDsa65(message, facilitator.secretKey, {
    context: RECEIPT_CONTEXT,
    deterministic: options?.deterministic,
  });
  return {
    fields,
    signature: bytesToBase64(signature),
    publicKey: bytesToBase64(facilitator.publicKey),
    hash: canonicalHashHex(BRIDGE_RECEIPT_DOMAIN, fields),
  };
}

export function verifyDeliveryReceipt(
  receipt: SignedDeliveryReceipt,
  expectedPublicKey?: Uint8Array,
): { valid: boolean; reason?: string } {
  try {
    const publicKey = base64ToBytes(receipt.publicKey);
    if (expectedPublicKey && !bytesEqual(publicKey, expectedPublicKey)) {
      return { valid: false, reason: "facilitator_key_mismatch" };
    }
    const signature = base64ToBytes(receipt.signature);
    const message = deliveryReceiptBytes(receipt.fields);
    const ok = verifyMlDsa65(signature, message, publicKey, { context: RECEIPT_CONTEXT });
    if (!ok) return { valid: false, reason: "invalid_receipt_signature" };
    const hash = canonicalHashHex(BRIDGE_RECEIPT_DOMAIN, receipt.fields);
    if (hash !== receipt.hash) return { valid: false, reason: "receipt_hash_mismatch" };
    return { valid: true };
  } catch {
    return { valid: false, reason: "invalid_receipt" };
  }
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}
