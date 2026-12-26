// Real money.
// Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.
import { existsSync } from "node:fs";
import {
  base58Decode,
  bridgeFetch,
  BridgePaymentError,
  deriveMlDsa65Keypair,
  hexToBytes,
  MainnetRpc,
  mainnetWalletFromSecretKey,
} from "@pq402xyz/sdk";
import { createQavviBridgeReview } from "@pq402xyz/sdk/qavvi";

if (existsSync(".env")) process.loadEnvFile(".env");

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}. The README explains each setting`);
  return value;
}

const url = process.argv[2];
if (!url) throw new Error("Usage: npm start -- <url>");
const { MAX_USDC, MAX_LAMPORTS } = process.env;
if (!MAX_USDC && !MAX_LAMPORTS) throw new Error("Set MAX_USDC, MAX_LAMPORTS or both. There is no default limit");

try {
  // Pays at most once. An asset without a limit is refused.
  const { response, receipt, receiptProblem } = await bridgeFetch(url, undefined, {
    wallet: mainnetWalletFromSecretKey(base58Decode(required("MAINNET_SECRET_KEY"))),
    authorizationKey: deriveMlDsa65Keypair(hexToBytes(required("BRIDGE_SEED"))),
    rpc: new MainnetRpc({ url: required("MAINNET_RPC_URL") }),
    ...(MAX_USDC ? { maxUsdc: BigInt(MAX_USDC) } : {}),
    ...(MAX_LAMPORTS ? { maxLamports: BigInt(MAX_LAMPORTS) } : {}),
    // Runs before anything is signed. If the review fails or Qavvi can't be reached, nothing is.
    review: createQavviBridgeReview({
      // `review.evidence` holds the payment in clear text, so keep it private. The receipt has only its digest.
      onReview: (review) => console.log("reviewed   ", review.amount, review.asset, "to", review.payTo),
    }),
    // Printed before the payment is sent, so you can look it up if anything goes wrong.
    onSigned: (payment) => console.log("transaction", payment.transaction),
  });
  console.log("status     ", response.status);
  console.log("receipt    ", receipt ? `${receipt.fields.amount} ${receipt.fields.asset} to ${receipt.fields.payTo}` : "none");
  if (receipt?.fields.qavviCapsuleReview) console.log("review     ", receipt.fields.qavviCapsuleReview);
  if (receiptProblem) console.log("problem    ", receiptProblem);
  console.log("resource   ", (await response.text()).slice(0, 120));
} catch (error) {
  if (!(error instanceof BridgePaymentError)) throw error;
  console.error(`${error.message}\npaid: ${error.paid}\ntransaction: ${error.payment.transaction}`);
  if (error.paid !== "no") console.error("Don't pay again. Look up the transaction first.");
  process.exitCode = 1;
}
