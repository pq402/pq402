import { bytesToHex } from "../bytes.js";
import { canonicalBytes, canonicalJson } from "../bridge/canonical.js";
import type { SplitPayment } from "../checkout/types.js";
import { ASSET_SOL, ASSET_USDC, MAINNET_GENESIS_HASH, NETWORK_MAINNET_BRIDGE, QAVVI_POLICY_DOMAIN, QAVVI_VERDICT_DOMAIN, USDC_DECIMALS, USDC_MINT } from "../constants.js";
import { sha256Hash } from "../crypto/hash.js";

/**
 * What an optional `@qavvi/capsules` review said, inside the ML-DSA-65 authorization and the archival receipt. The payer's
 * client gets it from a review whose signature and Intel TDX quote `@qavvi/capsules` has checked. The facilitator checks
 * that it fits the payment, but it never sees the review: `verifyQavviReviewBinding` compares the two, with the evidence.
 */
export interface QavviVerdict {
  /** The review's ID, from the receipt that Qavvi's worker signs. With several recipients, a hash of all the IDs. */
  verdictId: string;
  /** Hash of the policies that the worker enforced: these wallets and at most these amounts. See `qavviPolicyHash`. */
  policyHash: string;
  /** The `transactionDigest` of the exact transaction. The review's challenge commits to it. */
  txDigest: string;
  /** When the worker signed the review, by its own clock. With several recipients, the last of them. */
  reviewedAt: string;
}

export type QavviVerdictProblem = "invalid_verdict" | "no_review_digest" | "no_transaction_digest" | "transaction_digest_mismatch" | "policy_mismatch";

export interface QavviPaymentTerms {
  /** The Mainnet wallet that pays. */
  payer: string;
  payTo: string;
  amount: string;
  asset: string;
  splits?: SplitPayment[];
}

const hash = (domain: string, value: unknown) => bytesToHex(sha256Hash(canonicalBytes(domain, value)));
const isHash = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** One policy for each recipient, as `@qavvi/capsules` sends it to its worker. All of it follows from the payment's terms. */
export function qavviPolicies({ payer: sender, payTo, amount, asset, splits }: QavviPaymentTerms): object[] {
  if (asset !== ASSET_SOL && asset !== ASSET_USDC) throw new Error(`Qavvi can't review a payment in ${asset}`);
  return (splits ?? [{ payTo, amount }]).map((share) => {
    const parties = { genesisHash: MAINNET_GENESIS_HASH, sender, recipient: share.payTo };
    return asset === ASSET_SOL
      ? { ...parties, maxLamports: share.amount }
      : { ...parties, kind: "spl-transfer", mint: USDC_MINT, decimals: USDC_DECIMALS, maxAmount: share.amount };
  });
}

/** SHA-256 of the domain, a zero byte and the canonical JSON of `qavviPolicies`. Anyone with the receipt can compute it. */
export function qavviPolicyHash(terms: QavviPaymentTerms): string {
  return hash(QAVVI_POLICY_DOMAIN, qavviPolicies(terms));
}

/** The reviews in the evidence: one, or one for each recipient of a split payment. */
export function qavviReviews(evidence: unknown): unknown[] {
  return isObject(evidence) && Array.isArray(evidence.reviews) ? evidence.reviews : [evidence];
}

/** Reads the verdict from the evidence. Throws if the evidence isn't Qavvi's, or the reviews are for different challenges. */
export function qavviVerdict(evidence: unknown, txDigest: string): QavviVerdict {
  const challenge = isObject(evidence) ? evidence.challenge : undefined;
  const reviews = qavviReviews(evidence).map((review) => {
    const { capsule, policy, challenge: own } = (isObject(review) ? review : {}) as { capsule?: { evidence?: { receipt?: unknown } }; policy?: unknown; challenge?: unknown };
    const receipt = capsule?.evidence?.receipt;
    if (!isObject(receipt) || !isHash(receipt.id) || !Number.isSafeInteger(receipt.issuedAt) || !isObject(policy) || !isHash(own) || own !== challenge) {
      throw new Error("The evidence isn't a review by @qavvi/capsules");
    }
    return { id: receipt.id, issuedAt: receipt.issuedAt as number, policy };
  });
  if (reviews.length === 0) throw new Error("The evidence isn't a review by @qavvi/capsules");
  return {
    verdictId: reviews.length === 1 ? reviews[0]!.id : hash(QAVVI_VERDICT_DOMAIN, reviews.map((review) => review.id)),
    policyHash: hash(QAVVI_POLICY_DOMAIN, reviews.map((review) => review.policy)),
    txDigest,
    reviewedAt: new Date(Math.max(...reviews.map((review) => review.issuedAt))).toISOString(),
  };
}

/** Exactly the four fields, each in its only spelling. */
export function isQavviVerdict(value: unknown): value is QavviVerdict {
  if (!isObject(value) || Object.keys(value).sort().join() !== "policyHash,reviewedAt,txDigest,verdictId") return false;
  const { verdictId, policyHash, txDigest, reviewedAt } = value;
  if (![verdictId, policyHash, txDigest].every(isHash) || typeof reviewedAt !== "string") return false;
  const time = new Date(reviewedAt);
  return !Number.isNaN(time.getTime()) && time.toISOString() === reviewedAt;
}

/**
 * Checks offline that the verdict in an authorization or receipt fits the payment around it: the format, the review's
 * digest, the exact transaction, and the policy, which is computed again from the terms. Doesn't check any signature: use
 * `verifyReceipt` for that. Null if everything fits.
 */
export function checkQavviVerdict(
  fields: QavviPaymentTerms & { network?: string; qavviVerdict?: unknown; qavviCapsuleReview?: unknown; transactionDigest?: unknown },
): QavviVerdictProblem | null {
  const { qavviVerdict: verdict } = fields;
  if (!isQavviVerdict(verdict)) return "invalid_verdict";
  if (!isHash(fields.qavviCapsuleReview)) return "no_review_digest";
  if (!isHash(fields.transactionDigest)) return "no_transaction_digest";
  if (verdict.txDigest !== fields.transactionDigest) return "transaction_digest_mismatch";
  try {
    // Only Mainnet payments have such a policy.
    if ((fields.network ?? NETWORK_MAINNET_BRIDGE) === NETWORK_MAINNET_BRIDGE && verdict.policyHash === qavviPolicyHash(fields)) return null;
  } catch {
    // Terms that no policy fits.
  }
  return "policy_mismatch";
}

export const sameVerdict = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
