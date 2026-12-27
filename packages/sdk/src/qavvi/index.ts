import {
  ASSET_SOL,
  ASSET_USDC,
  canonicalJson,
  checkBridgeInstructions,
  checkQavviVerdict,
  paymentRecipients,
  qavviReviewDigest,
  USDC_MINT,
  type BridgeInspection,
  type BridgeReviewRequest,
  type BridgeSignRequest,
  type QavviVerdict,
} from "../index.js";
import { loadQavvi } from "./load.js";
import { qavviVerdict } from "./verdict.js";

/** Marks the evidence of a split payment, which holds one review for each recipient. */
const SPLIT_EVIDENCE = "pq402-qavvi-reviews-v1";

/**
 * An optional review of a Bridge Mode payment by `@qavvi/capsules`, a separate open-source package.
 *
 * What is reviewed: Qavvi accepts only a bare v0 message with one transfer. A PQ402 payment is a legacy
 * transaction that also has fee instructions and a memo. So Qavvi reviews a stand-in with the same payer,
 * recipient, amount and blockhash, one for each recipient, bound to the PQ402 authorization by its challenge. It never
 * sees the transaction that the wallet signs. PQ402 does that part itself, here: it decodes every instruction of the exact
 * transaction, refuses anything but this payment, and puts the transaction's digest into the challenge, so the review
 * can't be used for another one. Nothing here makes the transfer quantum-safe.
 */
interface QavviPayment {
  /** The Mainnet wallet that pays. */
  payer: string;
  /** The seller's Mainnet wallet. For USDC, its owner address rather than its token account. */
  payTo: string;
  /** 32 bytes as lowercase hex. For a PQ402 payment, the authorization's hash, without the review's digest. */
  challenge: string;
  recentBlockhash: string;
}

export interface QavviSolPayment extends QavviPayment {
  lamports: bigint | string;
}

export interface QavviUsdcPayment extends QavviPayment {
  /** In USDC's smallest unit: 1000000 is 1 USDC. */
  amount: bigint | string;
}

/** A review that passed, for exactly these terms. With several recipients, `payTo` is the first and `amount` the total. */
export interface QavviBridgeReview {
  asset: typeof ASSET_SOL | typeof ASSET_USDC;
  payer: string;
  payTo: string;
  amount: string;
  challenge: string;
  recentBlockhash: string;
  /** The Intel TDX worker that `@qavvi/capsules` is pinned to. */
  workerPin: string;
  /** When the review expires, in Unix milliseconds. The blockhash may expire sooner. */
  expiresAt: number;
  /**
   * Qavvi's signed review. Sensitive: it holds the payment in clear text.
   *
   * Qavvi's own `sign` isn't here on purpose. It signs the stand-in, which has no PQ402 memo, so sending
   * that would move the money without buying anything.
   */
  evidence: unknown;
}

/** The same, with what PQ402 read from the exact transaction. */
export interface QavviTransactionReview extends QavviBridgeReview {
  /** Every instruction of the transaction, decoded and compared by PQ402, and its digests. */
  inspection: BridgeInspection;
  /** Goes into the ML-DSA-65 authorization and the receipt. */
  verdict: QavviVerdict;
}

/** The part of Qavvi's answer that is checked again here. */
interface QavviGuard {
  readonly transfer: { readonly sender: string; readonly recipient: string; readonly recentBlockhash: string };
  readonly review: { readonly challenge: string };
  readonly workerPin: string;
  readonly expiresAt: number;
}

/**
 * Asks Qavvi's Intel TDX worker to review a SOL payment's terms, before anything is signed. Sends them
 * encrypted to qavvi.xyz. Throws unless the review passes.
 */
export async function reviewBridgeSolPaymentWithQavvi(payment: QavviSolPayment): Promise<QavviBridgeReview> {
  const { payer: sender, payTo: recipient, challenge, recentBlockhash } = payment;
  const lamports = String(payment.lamports);
  const [{ createTransferMessage }, { reviewMainnetPayment }] = await loadQavvi(() =>
    Promise.all([import("@qavvi/capsules"), import("@qavvi/capsules/payment")]),
  );
  const message = createTransferMessage({ sender, recipient, lamports, recentBlockhash, format: "v0" });
  const guard = await reviewMainnetPayment({ message, sender, recipient, lamports, challenge });
  return accept(guard, payment, ASSET_SOL, lamports, guard.transfer.lamports);
}

/** The same for USDC. Both wallets must already have a USDC account. */
export async function reviewBridgeUsdcPaymentWithQavvi(payment: QavviUsdcPayment): Promise<QavviBridgeReview> {
  const { payer: sender, payTo: recipient, challenge, recentBlockhash } = payment;
  const amount = String(payment.amount);
  const { createMainnetUsdcPayment, reviewMainnetUsdcPayment } = await loadQavvi(() => import("@qavvi/capsules/usdc"));
  const message = createMainnetUsdcPayment({ sender, recipient, amount, recentBlockhash });
  const guard = await reviewMainnetUsdcPayment({ message, sender, recipient, amount, challenge });
  if (guard.transfer.mint !== USDC_MINT) throw new Error("Qavvi reviewed another token, so nothing was signed");
  return accept(guard, payment, ASSET_USDC, amount, guard.transfer.amount);
}

function accept(
  guard: QavviGuard,
  { payer, payTo, challenge, recentBlockhash }: QavviPayment,
  asset: QavviBridgeReview["asset"],
  amount: string,
  reviewedAmount: string,
): QavviBridgeReview {
  const { transfer, review, workerPin, expiresAt } = guard;
  const same =
    transfer.sender === payer &&
    transfer.recipient === payTo &&
    transfer.recentBlockhash === recentBlockhash &&
    reviewedAmount === amount &&
    review.challenge === challenge;
  if (!same) throw new Error("Qavvi reviewed another payment, so nothing was signed");
  assertFresh(expiresAt);
  return { asset, payer, payTo, amount, challenge, recentBlockhash, workerPin, expiresAt, evidence: review };
}

/** Checked again after `onReview`, which may wait for a person. */
function assertFresh(expiresAt: number): void {
  if (!(expiresAt > Date.now())) throw new Error("Qavvi's review has expired, so nothing was signed");
}

export interface QavviBridgeGuardOptions {
  /** Called with a review that passed, before the wallet signs. If it throws, nothing more is signed or sent. */
  onReview?: (review: QavviTransactionReview) => Promise<void> | void;
}

/**
 * A `review` option for `bridgeFetch` and `prepareBridgePayment`. Qavvi reviews the terms before anything is signed,
 * after PQ402 has decoded and compared every instruction of the exact transaction. The digest of the evidence and its
 * verdict are then bound inside the ML-DSA-65 authorization and the archival receipt. If a check or the review fails, or
 * Qavvi can't be reached, the payment is refused. Keep the evidence from `onReview` private:
 * `verifyQavviReviewBinding` needs it later.
 */
export function createQavviBridgeReview(options: QavviBridgeGuardOptions = {}): (request: BridgeReviewRequest) => Promise<QavviTransactionReview> {
  return async ({ payer, terms, fields, challenge, recentBlockhash, transaction }) => {
    // The authorization's hash depends on this review, so the memo can't name it yet.
    const review = await reviewTransaction({ payer, challenge, recentBlockhash }, terms, fields, transaction, "0".repeat(64));
    await options.onReview?.(review);
    assertFresh(review.expiresAt);
    return review;
  };
}

/**
 * A `beforeSign` hook that makes the same checks, but binds nothing: the authorization is already signed, and the
 * receipt won't name the review. Use `createQavviBridgeReview` for that.
 */
export function createQavviBridgeGuard(options: QavviBridgeGuardOptions = {}): (request: BridgeSignRequest) => Promise<void> {
  return async ({ payer, terms, authorization, recentBlockhash, transaction }) => {
    const review = await reviewTransaction({ payer, challenge: authorization.hash, recentBlockhash }, terms, authorization.fields, transaction, authorization.hash);
    await options.onReview?.(review);
    assertFresh(review.expiresAt);
  };
}

async function reviewTransaction(
  rest: Omit<QavviPayment, "payTo">,
  terms: BridgeSignRequest["terms"],
  { payTo, amount, asset, splits, transactionDigest }: BridgeReviewRequest["fields"],
  transaction: Uint8Array,
  authorizationHash: string,
): Promise<QavviTransactionReview> {
  const { payTo: offered, splits: shares } = paymentRecipients(terms);
  if (offered !== payTo || terms.amount !== amount || terms.asset !== asset || canonicalJson(shares) !== canonicalJson(splits)) {
    throw new Error("The authorization doesn't match the payment terms, so nothing was signed");
  }
  if (asset !== ASSET_SOL && asset !== ASSET_USDC) throw new Error(`Qavvi can't review a payment in ${asset}`);
  const { payer, challenge, recentBlockhash } = rest;
  const checked = checkBridgeInstructions(transaction, { payer, payTo, amount, asset, splits, authorizationHash });
  if (!checked.ok || checked.inspection.recentBlockhash !== recentBlockhash) {
    throw new Error("The transaction isn't exactly the payment that would be reviewed, so nothing was signed");
  }
  const { inspection } = checked;
  if (transactionDigest !== undefined && inspection.transactionDigest !== transactionDigest) throw new Error("The authorization names another transaction, so nothing was signed");

  // Qavvi takes one transfer at a time, so each recipient gets a review of its own, all with the same challenge.
  const ask = (share: { payTo: string; amount: string }) =>
    asset === ASSET_SOL
      ? reviewBridgeSolPaymentWithQavvi({ ...rest, payTo: share.payTo, lamports: share.amount })
      : reviewBridgeUsdcPaymentWithQavvi({ ...rest, payTo: share.payTo, amount: share.amount });
  const reviews = await Promise.all((splits ?? [{ payTo, amount }]).map(ask));
  const [first] = reviews as [QavviBridgeReview];
  const evidence = splits ? { version: SPLIT_EVIDENCE, challenge, reviews: reviews.map((review) => review.evidence) } : first.evidence;
  const verdict = qavviVerdict(evidence, inspection.transactionDigest);
  const problem = checkQavviVerdict({ payer, payTo, amount, asset, splits, qavviVerdict: verdict, qavviCapsuleReview: qavviReviewDigest(evidence), transactionDigest: inspection.transactionDigest });
  if (problem) throw new Error("Qavvi enforced another policy than this payment's, so nothing was signed");
  return { ...first, amount, evidence, expiresAt: Math.min(...reviews.map((review) => review.expiresAt)), inspection, verdict };
}

export {
  createQavviEdgenetGuard,
  QavviPolicyError,
  type QavviEdgenetGuardOptions,
  type QavviEdgenetReview,
} from "./edgenet.js";
export { requireQavvi } from "./load.js";
export type { QavviVerdict } from "./verdict.js";
export type { BridgeReviewRequest, BridgeSignRequest };
