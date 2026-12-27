import { ASSET_SOL, ASSET_USDC, USDC_MINT } from "../constants.js";
import type { BridgeReviewRequest, BridgeSignRequest } from "../client/bridge.js";
import { loadQavvi } from "./load.js";

/**
 * An optional review of a Bridge Mode payment by `@qavvi/capsules`, a separate open-source package.
 *
 * What is reviewed: Qavvi accepts only a bare v0 message with one transfer. A PQ402 payment is a legacy
 * transaction that also has fee instructions and a memo. So Qavvi reviews a stand-in with the same payer,
 * recipient, amount and blockhash, bound to the PQ402 authorization by its challenge. It never sees the
 * transaction that the wallet signs. The challenge commits to that transaction's digest, so the review can't be used
 * for another one, and PQ402 compares the bytes itself. Nothing here makes it quantum-safe.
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

/** A review that passed, for exactly these terms. */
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
  if (!(expiresAt > Date.now())) throw new Error("Qavvi's review has expired, so nothing was signed");
  return { asset, payer, payTo, amount, challenge, recentBlockhash, workerPin, expiresAt, evidence: review };
}

export interface QavviBridgeGuardOptions {
  /** Called with a review that passed, before the wallet signs. If it throws, nothing more is signed or sent. */
  onReview?: (review: QavviBridgeReview) => Promise<void> | void;
}

/**
 * A `review` option for `bridgeFetch` and `prepareBridgePayment`. Qavvi reviews the terms before anything is signed,
 * and the digest of its evidence is then bound inside the ML-DSA-65 authorization and the archival receipt. If the
 * review fails or Qavvi can't be reached, the payment is refused. Keep the evidence from `onReview` private:
 * `verifyQavviReviewBinding` needs it later.
 */
export function createQavviBridgeReview(options: QavviBridgeGuardOptions = {}): (request: BridgeReviewRequest) => Promise<QavviBridgeReview> {
  return async ({ payer, terms, fields, challenge, recentBlockhash }) => {
    const review = await reviewTerms({ payer, challenge, recentBlockhash }, terms, fields);
    await options.onReview?.(review);
    return review;
  };
}

/**
 * A `beforeSign` hook that asks for the same review, but binds nothing: the authorization is already signed, and the
 * receipt won't name the review. Use `createQavviBridgeReview` for that.
 */
export function createQavviBridgeGuard(options: QavviBridgeGuardOptions = {}): (request: BridgeSignRequest) => Promise<void> {
  return async ({ payer, terms, authorization, recentBlockhash }) => {
    const review = await reviewTerms({ payer, challenge: authorization.hash, recentBlockhash }, terms, authorization.fields);
    await options.onReview?.(review);
  };
}

async function reviewTerms(
  rest: Omit<QavviPayment, "payTo">,
  terms: BridgeSignRequest["terms"],
  { payTo, amount, asset }: BridgeReviewRequest["fields"],
): Promise<QavviBridgeReview> {
  if (terms.extra?.splits !== undefined) throw new Error("Qavvi reviews one transfer, so it can't review a payment with several recipients");
  if (terms.payTo !== payTo || terms.amount !== amount || terms.asset !== asset) {
    throw new Error("The authorization doesn't match the payment terms, so nothing was signed");
  }
  if (asset === ASSET_SOL) return reviewBridgeSolPaymentWithQavvi({ ...rest, payTo, lamports: amount });
  if (asset === ASSET_USDC) return reviewBridgeUsdcPaymentWithQavvi({ ...rest, payTo, amount });
  throw new Error(`Qavvi can't review a payment in ${asset}`);
}

export type { BridgeReviewRequest, BridgeSignRequest };
