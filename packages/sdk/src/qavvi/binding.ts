import { bytesToHex } from "../bytes.js";
import { verifyBridgeAuthorization, type BridgeAuthorizationFields, type SignedBridgeAuthorization } from "../bridge/authorization.js";
import { canonicalBytes, canonicalHashHex, canonicalJson } from "../bridge/canonical.js";
import { verifyDeliveryReceipt, type SignedDeliveryReceipt } from "../bridge/receipt.js";
import { BRIDGE_AUTH_DOMAIN, QAVVI_REVIEW_DOMAIN } from "../constants.js";
import { sha256Hash } from "../crypto/hash.js";

/**
 * Ties an optional `@qavvi/capsules` review to a payment. The review's challenge is the hash of the authorization
 * without `qavviCapsuleReview`, and that field then holds the review's digest. A challenge that covered the
 * digest would be circular.
 */

/** SHA-256 of the domain, a zero byte and the review's canonical JSON, as hex. Throws on anything JSON would change. */
export function qavviReviewDigest(evidence: unknown): string {
  const plain = typeof evidence === "object" && evidence !== null && !Array.isArray(evidence);
  if (!plain || canonicalJson(JSON.parse(JSON.stringify(evidence))) !== canonicalJson(evidence)) {
    throw new Error("The review evidence must be a plain JSON object");
  }
  return bytesToHex(sha256Hash(canonicalBytes(QAVVI_REVIEW_DOMAIN, evidence)));
}

/** What a review's challenge has to be: the hash of these fields without the review's digest. */
export function qavviReviewChallenge(fields: BridgeAuthorizationFields): string {
  const reviewed = { ...fields };
  delete reviewed.qavviCapsuleReview;
  return canonicalHashHex(BRIDGE_AUTH_DOMAIN, reviewed);
}

export function evidenceChallenge(evidence: unknown): unknown {
  return typeof evidence === "object" && evidence !== null ? (evidence as { challenge?: unknown }).challenge : undefined;
}

export type QavviReviewProblem =
  | "invalid_evidence"
  | "invalid_authorization"
  | "invalid_receipt"
  | "authorization_mismatch"
  | "no_review_digest"
  | "review_digest_mismatch"
  | "review_challenge_mismatch";

export interface QavviReviewCheck {
  valid: boolean;
  reason?: QavviReviewProblem;
  /** The digest computed from the evidence. */
  digest?: string;
  /** False if there was only a receipt. It names the authorization's final hash, which the review couldn't know. */
  challengeChecked: boolean;
}

/**
 * Checks private review evidence against the authorization, the receipt or both: their signatures, the digest and,
 * with an authorization, the review's challenge. It doesn't check Qavvi's own signature or Intel's: that takes
 * `verifySolanaReview` from `@qavvi/capsules`. Without `receiptKey`, a receipt signed with any key passes.
 */
export function verifyQavviReviewBinding(input: {
  evidence: unknown;
  authorization?: SignedBridgeAuthorization;
  receipt?: SignedDeliveryReceipt;
  /** The facilitator's ML-DSA-65 key, from a source you trust. */
  receiptKey?: Uint8Array;
}): QavviReviewCheck {
  const { evidence, authorization, receipt, receiptKey } = input;
  if (!authorization && !receipt) throw new Error("Pass the authorization, the receipt or both");
  const fail = (reason: QavviReviewProblem, digest?: string): QavviReviewCheck => ({ valid: false, reason, digest, challengeChecked: false });
  let digest: string;
  try {
    digest = qavviReviewDigest(evidence);
  } catch {
    return fail("invalid_evidence");
  }
  // An old authorization has expired, and still proves what was signed.
  if (authorization && !verifyBridgeAuthorization(authorization, { at: 0 }).valid) return fail("invalid_authorization", digest);
  if (receipt && !verifyDeliveryReceipt(receipt, receiptKey).valid) return fail("invalid_receipt", digest);
  if (authorization && receipt && receipt.fields.authorizationHash !== authorization.hash) return fail("authorization_mismatch", digest);
  for (const signed of [authorization, receipt]) {
    if (!signed) continue;
    if (signed.fields.qavviCapsuleReview === undefined) return fail("no_review_digest", digest);
    if (signed.fields.qavviCapsuleReview !== digest) return fail("review_digest_mismatch", digest);
  }
  if (!authorization) return { valid: true, digest, challengeChecked: false };
  if (evidenceChallenge(evidence) !== qavviReviewChallenge(authorization.fields)) return fail("review_challenge_mismatch", digest);
  return { valid: true, digest, challengeChecked: true };
}
