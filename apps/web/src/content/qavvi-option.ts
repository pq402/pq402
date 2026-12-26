const pay = `// Real money. Your options hold your wallet, authorization key,
// RPC server and limits.
export const pay = (url: string, options: BridgePaymentOptions) =>
  bridgeFetch(url, undefined, `;

/** The same Bridge Mode payment without and with the optional review. A test compiles both. */
export const withoutReview = `import { bridgeFetch, type BridgePaymentOptions } from "@pq402xyz/sdk";

${pay}options);`;

export const withReview = `import { bridgeFetch, type BridgePaymentOptions } from "@pq402xyz/sdk";
import { createQavviBridgeReview } from "@pq402xyz/sdk/qavvi";

${pay}{
    ...options,
    // Runs before anything is signed. Its digest goes into the receipt.
    review: createQavviBridgeReview(),
  });`;
