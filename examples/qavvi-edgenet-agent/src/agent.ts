// The agent's payment tool: limits that the model can't change, then a review by the optional @qavvi/capsules, then the wallet.
import { createPq402Tool, type Pq402ToolOptions } from "@pq402xyz/sdk/agents";
import { createQavviEdgenetGuard, type QavviEdgenetReview } from "@pq402xyz/sdk/qavvi";

/** The most that Qavvi's review may let through for one payment, in lamports. */
export const REVIEW_LIMIT = 2_000_000n;

export interface ReviewEvents {
  onReview: (review: QavviEdgenetReview) => void;
  /** Why a payment was stopped before the signature. The model only hears that it wasn't made. */
  onRefused: (reason: unknown) => void;
}

export function createReviewedTool(origin: string, { onReview, onRefused }: ReviewEvents, options: Partial<Pq402ToolOptions> = {}) {
  const review = createQavviEdgenetGuard({ maxLamports: REVIEW_LIMIT, onReview });
  return createPq402Tool({
    allowedOrigins: [origin],
    // Above the review's limit, so that the demo shows the review refusing a price that these would let through.
    maxPerCall: 10_000_000n,
    budget: 20_000_000n,
    // Gets the exact transaction before the ML-DSA-44 wallet signs it. If it throws, nothing is signed or sent.
    beforeEdgenetSign: async (request) => {
      try {
        await review(request);
      } catch (error) {
        onRefused(error);
        throw error;
      }
    },
    ...options,
  });
}
