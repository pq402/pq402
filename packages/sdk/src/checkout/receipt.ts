import { canonicalJson } from "../bridge/canonical.js";
import { verifyDeliveryReceipt, type SignedDeliveryReceipt } from "../bridge/receipt.js";
import { decodeReceiptKey, HOSTED_RECEIPT_KEY, receiptKeyFingerprint } from "../bridge/trust.js";
import { isWholeNumber } from "../checks.js";
import { isCheckoutOrder, orderDigest } from "./order.js";

export type CheckoutReceiptProblem =
  | "invalid_receipt"
  | "facilitator_key_mismatch"
  | "invalid_receipt_signature"
  | "receipt_hash_mismatch"
  | "invalid_order"
  | "order_mismatch"
  | "payment_mismatch";

/**
 * Checks a checkout receipt offline: its ML-DSA-65 signature, whose it is, and that it is for exactly this order, amount
 * and recipients. Takes untrusted JSON. Without `publicKey`, only the key of PQ402's hosted facilitator is accepted.
 *
 * It shows that the facilitator saw this order paid. It doesn't show that the seller delivered, or who the seller is.
 */
export function verifyCheckoutReceipt(
  input: { order: unknown; receipt: unknown },
  publicKey?: Uint8Array | string,
): { valid: true } | { valid: false; reason: CheckoutReceiptProblem } {
  const fail = (reason: CheckoutReceiptProblem) => ({ valid: false as const, reason });
  const expected = typeof publicKey === "string" ? decodeReceiptKey(publicKey) : publicKey;
  if (expected === null) throw new Error("publicKey must be an ML-DSA-65 public key");
  const receipt = input.receipt as SignedDeliveryReceipt;
  const checked = verifyDeliveryReceipt(receipt, expected);
  if (!checked.valid) return fail(checked.reason as CheckoutReceiptProblem);
  if (!expected && receiptKeyFingerprint(receipt.publicKey) !== HOSTED_RECEIPT_KEY) return fail("facilitator_key_mismatch");
  const { order } = input;
  if (!isCheckoutOrder(order)) return fail("invalid_order");
  const { fields } = receipt;
  if (fields.order !== orderDigest(order)) return fail("order_mismatch");
  const same =
    fields.network === order.network &&
    fields.asset === order.asset &&
    fields.payTo === order.payTo &&
    canonicalJson(fields.splits ?? null) === canonicalJson(order.splits) &&
    // Someone who paid more has paid for the order too.
    isWholeNumber(fields.amount) &&
    BigInt(fields.amount) >= BigInt(order.total);
  return same ? { valid: true } : fail("payment_mismatch");
}
