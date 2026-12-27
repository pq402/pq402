import { bytesToHex } from "../bytes.js";
import { verifyBridgeAuthorization, type BridgeAuthorizationFields, type SignedBridgeAuthorization } from "../bridge/authorization.js";
import { digestBridgeTransaction } from "../bridge/mainnet.js";
import { canonicalBytes, canonicalHashHex, canonicalJson } from "../bridge/canonical.js";
import { verifyDeliveryReceipt, type SignedDeliveryReceipt } from "../bridge/receipt.js";
import { BRIDGE_AUTH_DOMAIN, QAVVI_REVIEW_DOMAIN } from "../constants.js";
import { sha256Hash } from "../crypto/hash.js";
import { inspectBridgeTransaction } from "../bridge/instructions.js";
import { checkQavviVerdict, qavviReviews, qavviVerdict, sameVerdict, type QavviVerdict } from "./verdict.js";

/**
 * Ties an optional `@qavvi/capsules` review to a payment. The review's challenge is the hash of the authorization
 * without `qavviCapsuleReview` and `qavviVerdict`, and those fields then hold the review's digest and what it said. A challenge that covered the
 * digest would be circular. From 0.8.0 it covers `transactionDigest`, so a review can't be used for another transaction.
 * Qavvi itself reviews a stand-in with the same terms, and never sees the transaction that the wallet signs.
 */

/** SHA-256 of the domain, a zero byte and the review's canonical JSON, as hex. Throws on anything JSON would change. */
export function qavviReviewDigest(evidence: unknown): string {
  const plain = typeof evidence === "object" && evidence !== null && !Array.isArray(evidence);
  if (!plain || canonicalJson(JSON.parse(JSON.stringify(evidence))) !== canonicalJson(evidence)) {
    throw new Error("The review evidence must be a plain JSON object");
  }
  return bytesToHex(sha256Hash(canonicalBytes(QAVVI_REVIEW_DOMAIN, evidence)));
}

/** What a review's challenge has to be: the hash of these fields without the review's digest and verdict. */
export function qavviReviewChallenge(fields: BridgeAuthorizationFields): string {
  const reviewed = { ...fields };
  delete reviewed.qavviCapsuleReview;
  delete reviewed.qavviVerdict;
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
  | "review_challenge_mismatch"
  | "verdict_mismatch"
  | "no_transaction_digest"
  | "transaction_digest_mismatch";

export interface QavviReviewCheck {
  valid: boolean;
  reason?: QavviReviewProblem;
  /** The digest computed from the evidence. */
  digest?: string;
  /** False if there was only a receipt. It names the authorization's final hash, which the review couldn't know. */
  challengeChecked: boolean;
  /**
   * The digest of the exact transaction, if the authorization or receipt names one. The review's challenge commits to
   * it if `challengeChecked` is true. Payments from before 0.8.0 have none: their review names only the terms.
   */
  transactionDigest?: string;
  /** What the review said, if the authorization or receipt has it. It is the one in the evidence, and fits the payment. */
  verdict?: QavviVerdict;
  /** Whether `transaction` was given and is, byte for byte, the authorized one. */
  transactionChecked: boolean;
}

/**
 * Checks private review evidence against the authorization, the receipt or both: their signatures, the digest and,
 * with an authorization, the review's challenge. With `transaction`, also that this is the exact transaction that was
 * authorized. That doesn't mean that Qavvi reviewed it: the review is of a stand-in with the same terms.
 *
 * It doesn't check Qavvi's own signature or Intel's: that takes `verifySolanaReview` from `@qavvi/capsules`. Without
 * `receiptKey`, a receipt signed with any key passes.
 */
export function verifyQavviReviewBinding(input: {
  evidence: unknown;
  authorization?: SignedBridgeAuthorization;
  receipt?: SignedDeliveryReceipt;
  /** The facilitator's ML-DSA-65 key, from a source you trust. */
  receiptKey?: Uint8Array;
  /** The serialized Mainnet transaction, such as `signedTransaction` of a payment. */
  transaction?: Uint8Array;
}): QavviReviewCheck {
  const { evidence, authorization, receipt, receiptKey, transaction } = input;
  if (!authorization && !receipt) throw new Error("Pass the authorization, the receipt or both");
  const fail = (reason: QavviReviewProblem, digest?: string): QavviReviewCheck => ({ valid: false, reason, digest, challengeChecked: false, transactionChecked: false });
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
  if (authorization && evidenceChallenge(evidence) !== qavviReviewChallenge(authorization.fields)) return fail("review_challenge_mismatch", digest);
  const named = [authorization, receipt].flatMap((signed) => (signed ? [signed.fields.transactionDigest] : []));
  const transactionDigest = named.find((item) => item !== undefined);
  if (transactionDigest === undefined ? transaction : named.includes(undefined)) return fail("no_transaction_digest", digest);
  if (named.some((item) => item !== transactionDigest)) return fail("transaction_digest_mismatch", digest);
  // A receipt from a facilitator older than the verdict leaves it out, and is then refused like one without a digest.
  const verdicts = [authorization, receipt].flatMap((signed) => (signed ? [signed.fields.qavviVerdict] : []));
  const verdict = verdicts.find((item) => item !== undefined);
  if (verdict !== undefined) {
    // The authorization doesn't name the Mainnet wallet. The transaction does, and without it only the evidence.
    const fits = () => {
      if (receipt && checkQavviVerdict(receipt.fields) !== null) return false;
      if (!authorization) return true;
      const [review] = qavviReviews(evidence) as [{ policy?: { sender?: unknown } }?];
      const payer = receipt?.fields.payer ?? (transaction ? inspectBridgeTransaction(transaction).payer : String(review?.policy?.sender));
      return checkQavviVerdict({ ...authorization.fields, payer }) === null;
    };
    try {
      const said = qavviVerdict(evidence, transactionDigest!);
      if (!verdicts.every((item) => sameVerdict(item, said)) || !fits()) return fail("verdict_mismatch", digest);
    } catch {
      return fail("verdict_mismatch", digest);
    }
  }
  if (transaction) {
    let same = false;
    try {
      const found = digestBridgeTransaction(transaction);
      same = found.transactionDigest === transactionDigest && found.authorizationHash === (authorization?.hash ?? receipt!.fields.authorizationHash);
    } catch {
      // Not a transaction with exactly one PQ402 memo.
    }
    if (!same) return fail("transaction_digest_mismatch", digest);
  }
  return { valid: true, digest, challengeChecked: Boolean(authorization), transactionChecked: Boolean(transaction), ...(transactionDigest !== undefined && { transactionDigest }), ...(verdict && { verdict }) };
}
