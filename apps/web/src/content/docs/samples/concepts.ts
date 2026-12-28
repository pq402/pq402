/** Samples for the concept, network, Mainnet and resource pages. Each is a complete module that type-checks alone. */

/** /docs/how-it-works */
export const stepByStep = `import {
  agentFromKeypair, deriveMlDsa44Keypair, hexToBytes,
  PQ402_API_BASE, preparePayment, sendPayment,
} from "@pq402xyz/sdk";

const url = \`\${PQ402_API_BASE}/demo/protected\`;
const seed = hexToBytes(process.env.AGENT_SEED!);
const signer = agentFromKeypair(deriveMlDsa44Keypair(seed));

// 1. Ask. The answer is HTTP 402 with the seller's terms.
const challenge = await fetch(url);

// 2. Check the terms and sign. Nothing is sent to the seller yet.
const payment = await preparePayment(url, challenge, { signer, maxLamports: 10_000n });
console.log(payment.terms.amount, payment.transaction);

// 3. Send the signed payment. The seller verifies and settles it.
const { response, receipt, receiptProblem } = await sendPayment(payment);

// 4. receiptProblem is null if the receipt proves this payment.
console.log(response.status, receipt?.fields.settledAt, receiptProblem);`;

export const checkReceipt = `import { verifyReceipt } from "@pq402xyz/sdk";

/** Offline. PQ402's published receipt key is built into the SDK. */
export function isPaid(untrusted: unknown) {
  const checked = verifyReceipt(untrusted, {
    payTo: "YOUR_SOLANA_ADDRESS",
    network: "solana-edgenet-pq",
    asset: "SOL",
    minAmount: 1_000_000, // 0.001 SOL
  });
  if (!checked.valid) return { paid: false, reason: checked.reason };
  // Use the receipt that was checked, not the input.
  return { paid: true, transaction: checked.receipt.fields.transaction };
}`;

/** /docs/networks */
export const twoNetworks = `import { nextPaywall, PQ402_API_BASE } from "@pq402xyz/sdk";

const report = () => Response.json({ report: "paid content" });

// Test SOL with no value. Edgenet is the default network.
export const testRoute = nextPaywall(report, {
  networks: ["solana-edgenet-pq"],
  priceLamports: 1_000_000, // 0.001 test SOL
  payTo: "YOUR_EDGENET_ADDRESS",
  facilitatorUrl: PQ402_API_BASE,
});

// Real USDC. Keep it on a separate route.
export const liveRoute = nextPaywall(report, {
  networks: ["solana-mainnet-bridge"],
  priceUsdc: 250_000, // 0.25 USDC
  payTo: "YOUR_MAINNET_WALLET",
  facilitatorUrl: PQ402_API_BASE,
  origin: "https://example.com",
});`;

/** /docs/go-live */
export const preflight = `import { isMainnetWallet, MainnetRpc, PQ402_API_BASE, usdcAccount } from "@pq402xyz/sdk";

const payTo = process.env.PAY_TO!;
const problems: string[] = [];

if (!isMainnetWallet(payTo)) {
  problems.push("PAY_TO isn't an ordinary Mainnet wallet");
} else {
  // Only for prices in USDC: the wallet's USDC account has to exist already.
  const rpc = new MainnetRpc({ url: process.env.MAINNET_RPC_URL! });
  await rpc.assertMainnet();
  const account = await rpc.call<{ value: unknown }>("getAccountInfo", [
    usdcAccount(payTo), { encoding: "base64", commitment: "finalized" },
  ]);
  if (!account.value) problems.push("PAY_TO has no USDC account");
}

// The facilitator lists Mainnet only while it can check Mainnet payments.
const status = await (await fetch(\`\${PQ402_API_BASE}/status\`)).json();
if (!status.modes.includes("solana-mainnet-bridge"))
  problems.push("Mainnet payments can't be checked now");
if (!status.replayProtection?.ready) problems.push("Replay protection isn't ready");

console.log(problems.length ? problems : "Ready");
process.exitCode = problems.length ? 1 : 0;`;

export const mainnetLink = `import { createPaymentLink } from "@pq402xyz/sdk";

// Real money. Start with a small amount and pay it yourself.
const { url, merchantToken } = await createPaymentLink({
  mode: "product",
  merchantName: "Example Shop",
  title: "Quarterly report",
  network: "solana-mainnet-bridge",
  asset: "USDC",
  payTo: "YOUR_MAINNET_WALLET",
  // 0.25 USDC
  lineItems: [{ description: "Report, PDF", quantity: 1, unitAmount: "250000" }],
});

console.log("Pay this first:", url);
// Shown once. Keep it like a password.
console.log("Merchant token:", merchantToken);`;

/** /docs/bridge */
export const bridgeBound = `import { bridgeFetch, type BridgePaymentOptions } from "@pq402xyz/sdk";

// Your options hold your wallet, authorization key, RPC server and limits.
export const payBound = (url: string, options: BridgePaymentOptions) =>
  bridgeFetch(url, undefined, { ...options, bindTransaction: true });`;

export const bridgeRecover = `import {
  BridgePaymentError, bridgeFetch, broadcastBridgePayment, sendPayment,
  type BridgePaymentOptions, type PreparedBridgePayment,
} from "@pq402xyz/sdk";

/** Finishes a payment that is already signed. It never signs a second one. */
export async function claim(
  payment: PreparedBridgePayment,
  options: BridgePaymentOptions,
) {
  // Sends the same transaction, which can land only once, and waits until it is final.
  if (options.rpc) await broadcastBridgePayment(payment, options.rpc);
  return sendPayment(payment);
}

export async function payOnce(
  url: string,
  options: BridgePaymentOptions,
  save: (payment: PreparedBridgePayment) => Promise<void>,
) {
  try {
    // onSigned runs before the transfer is sent, so a crash can't lose the proof.
    return await bridgeFetch(url, undefined, { ...options, onSigned: save });
  } catch (error) {
    if (!(error instanceof BridgePaymentError) || error.paid === "no") throw error;
    return claim(error.payment, options);
  }
}`;

/** /docs/review */
export const checkReview = `import {
  verifyQavviReviewBinding, type PreparedBridgePayment, type SignedDeliveryReceipt,
} from "@pq402xyz/sdk";

/** evidence is what onReview gave you. Keep it private. */
export function namesThisReview(
  evidence: unknown,
  payment: PreparedBridgePayment,
  receipt: SignedDeliveryReceipt,
) {
  const { payload } = payment.payload;
  if (payload.mode !== "solana-mainnet-bridge") throw new Error("Not on Mainnet");
  return verifyQavviReviewBinding({
    evidence,
    receipt,
    authorization: payload.authorization,
    receiptKey: payment.receiptKey,
    transaction: payment.signedTransaction,
  });
}`;
