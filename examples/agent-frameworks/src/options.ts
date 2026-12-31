import type { PayToolOptions } from "@pq402xyz/adapters/ai-sdk";

/** What to buy. The default is the sample of the local simulator, which `npx @pq402xyz/sdk dev` starts. */
export const url = process.argv[2] ?? "http://localhost:4020/protected";

/** The limits are the same for every framework. The model can't see or change them. */
export const options: PayToolOptions = {
  allowedOrigins: [new URL(url).origin],
  maxPerCall: 2_000_000n, // 0.002 test SOL
  budget: 10_000_000n, // 0.01 test SOL in total, until this program ends
  // Keep the receipt here. The model gets the transaction ID, not the receipt.
  onPayment: ({ paid, amount, transaction, receipt }) =>
    console.log(`paid: ${paid}, ${amount} lamports, transaction ${transaction}, receipt: ${receipt ? "yes" : "no"}`),
};

export const prompt = `Buy ${url} and tell me what it says.`;
