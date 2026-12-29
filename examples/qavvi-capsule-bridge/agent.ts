// An agent's payment tool on Mainnet: your limits, then a review by the optional @qavvi/capsules, then the wallet.
// Real money, except with --check, which reviews a sample payment and never signs or sends one.
// Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.
import { existsSync } from "node:fs";
import { base58Decode, deriveMlDsa65Keypair, hexToBytes, MainnetRpc, mainnetWalletFromSecretKey } from "@pq402xyz/sdk";
import { createPq402Tool, type Pq402ToolOptions } from "@pq402xyz/sdk/agents";
import { createQavviBridgeReview } from "@pq402xyz/sdk/qavvi";
import { samplePayment } from "./check.js";
import { savePayment, warnIfSent } from "./save.js";

/** What differs between your payment and the sample. The review is the same. */
export interface Settings extends Pick<Pq402ToolOptions, "fetch"> {
  url: string;
  mainnet: Omit<NonNullable<Pq402ToolOptions["mainnet"]>, "review">;
}

function yourPayment(url: string | undefined): Settings {
  if (!url) throw new Error("Usage: npm run agent -- <url>, or npm run agent:check");
  if (existsSync(".env")) process.loadEnvFile(".env");
  const required = (name: string) => {
    const value = process.env[name];
    if (!value) throw new Error(`Set ${name}. The README explains each setting`);
    return value;
  };
  const { MAX_USDC, MAX_LAMPORTS } = process.env;
  if (!MAX_USDC && !MAX_LAMPORTS) throw new Error("Set MAX_USDC, MAX_LAMPORTS or both. There is no default limit");
  return {
    url,
    mainnet: {
      wallet: mainnetWalletFromSecretKey(base58Decode(required("MAINNET_SECRET_KEY"))),
      authorizationKey: deriveMlDsa65Keypair(hexToBytes(required("BRIDGE_SEED"))),
      rpc: new MainnetRpc({ url: required("MAINNET_RPC_URL") }),
      maxPerCall: { ...(MAX_USDC && { usdc: BigInt(MAX_USDC) }), ...(MAX_LAMPORTS && { lamports: BigInt(MAX_LAMPORTS) }) },
      budget: { ...(MAX_USDC && { usdc: BigInt(required("BUDGET_USDC")) }), ...(MAX_LAMPORTS && { lamports: BigInt(required("BUDGET_LAMPORTS")) }) },
      // Printed before the payment is sent, so you can look it up if anything goes wrong.
      onSigned: (payment) => console.log("transaction", payment.transaction),
    },
  };
}

const sample = process.argv.includes("--check") ? samplePayment() : null;
const { url, mainnet, fetch } = sample ?? yourPayment(process.argv[2]);
let reviewed = false;

const tool = createPq402Tool({
  allowedOrigins: [new URL(url).origin],
  // No payments on the test network.
  maxPerCall: 0n,
  budget: 0n,
  fetch,
  // Called once a payment was sent, whatever became of it.
  onPayment: savePayment,
  mainnet: {
    ...mainnet,
    // Called only for a price within both limits, and before anything is signed.
    review: createQavviBridgeReview({
      onReview: (review) => {
        reviewed = true;
        // Ask a person here if you want to, with a time limit: until this ends, the payment holds its part of the budget.
        // If it throws, or takes until the review has expired, nothing is signed.
        // `review.evidence` holds the payment in clear text, so keep it private. The receipt has only its digest.
        console.log("reviewed   ", review.amount, review.asset, "to", review.payTo);
      },
    }),
  },
});

// Give the model `tool.anthropic`, `tool.openai` or `tool.openaiChat`. This call stands in for the model's.
const result = await tool.execute({ url, method: "GET" });
if (!sample) {
  console.log(JSON.stringify(result, null, 2));
  warnIfSent(result.payment);
  if (!result.ok) process.exitCode = 1;
} else if (reviewed && sample.walletAsked()) {
  console.log("stopped     before the wallet signed. Nothing was sent");
} else {
  console.error(`The review didn't pass: ${result.error?.code}. Nothing was signed or sent`);
  process.exitCode = 1;
}
