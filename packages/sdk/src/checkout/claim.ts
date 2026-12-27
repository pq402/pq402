import { canonicalBytes } from "../bridge/canonical.js";
import { base64ToBytes, bytesToBase64, utf8ToBytes } from "../bytes.js";
import { signMlDsa44, verifyMlDsa44 } from "../crypto/mldsa.js";

const DOMAIN = "pq402-checkout-fulfillment-claim-v1";
const options = { context: utf8ToBytes("pq402-fulfillment-claim") };

/** What the paying Edgenet wallet signs. Its transaction doesn't name the order, so this says which order it is for. */
export interface FulfillmentClaimFields {
  orderDigest: string;
  transaction: string;
}
/** ML-DSA-44, base64. Without it, whoever got hold of the signed transaction first could use it for an order with a key of their own. */
export function signFulfillmentClaim({ orderDigest, transaction }: FulfillmentClaimFields, secretKey: Uint8Array): string {
  return bytesToBase64(signMlDsa44(canonicalBytes(DOMAIN, { orderDigest, transaction }), secretKey, options));
}
/** `publicKey` is the paying wallet's, from the transaction that it signed. */
export function verifyFulfillmentClaim(claim: unknown, { orderDigest, transaction }: FulfillmentClaimFields, publicKey: Uint8Array): boolean {
  // 2,420 bytes.
  if (typeof claim !== "string" || claim.length !== 3228) return false;
  try {
    return verifyMlDsa44(base64ToBytes(claim), canonicalBytes(DOMAIN, { orderDigest, transaction }), publicKey, options);
  } catch {
    return false;
  }
}
