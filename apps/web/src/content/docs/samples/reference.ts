/** Samples of the SDK reference. Each one is a complete module. */
export const preparePayment = `import {
  agentFromKeypair, deriveMlDsa44Keypair, hexToBytes,
  PaymentLimitError, preparePayment, sendPayment,
} from "@pq402xyz/sdk";

const seed = hexToBytes(process.env.AGENT_SEED!);
const signer = agentFromKeypair(deriveMlDsa44Keypair(seed));

export async function buy(url: string, save: (transaction: string) => Promise<void>) {
  const answer = await fetch(url);
  if (answer.status !== 402) return answer;
  try {
    // Checks the terms and signs. Nothing has been sent yet.
    const payment = await preparePayment(url, answer, { signer, maxLamports: 10_000n });
    await save(payment.transaction);
    const { response, receiptProblem } = await sendPayment(payment);
    // It may have gone through. Look up the transaction before paying again.
    if (receiptProblem) throw new Error(\`Check \${payment.transaction}: \${receiptProblem}\`);
    return response;
  } catch (error) {
    if (error instanceof PaymentLimitError) console.error("Too expensive:", error.amount);
    throw error;
  }
}`;

export const recoverLostReceipt = `import { recoverReceipt, sendPayment, type PreparedPayment } from "@pq402xyz/sdk";

/** Sends a prepared payment once. If the answer is lost, asks for its receipt instead of paying again. */
export async function payOnce(payment: PreparedPayment) {
  try {
    const { response, receipt, receiptProblem } = await sendPayment(payment);
    if (receiptProblem) throw new Error(receiptProblem);
    return { response, receipt };
  } catch (error) {
    const { receipt, reason } = await recoverReceipt(payment);
    if (!receipt) throw new Error(\`Check \${payment.transaction} before paying again: \${reason}\`, { cause: error });
    // It settled. The content is still missing, so show the seller this receipt.
    return { response: null, receipt };
  }
}`;

export const verifyAnyReceipt = `import { verifyReceipt } from "@pq402xyz/sdk";

/** Takes an object, JSON or the X-PQ402-RECEIPT header. Makes no network call. */
export function isPaid(receipt: unknown) {
  const checked = verifyReceipt(receipt, {
    network: "solana-edgenet-pq",
    asset: "SOL",
    payTo: "YOUR_SOLANA_ADDRESS",
    minAmount: 1_000_000, // 0.001 SOL
    resource: "https://shop.example/api/report",
  });
  if (!checked.valid) console.log("Refused:", checked.reason);
  return checked.valid;
}`;

export const agentFetch = `import { createPq402Fetch, Pq402AgentError } from "@pq402xyz/sdk/agents";

const paidFetch = createPq402Fetch({
  allowedOrigins: ["https://pq402.com"],
  maxPerCall: 2_000_000n, // lamports of test SOL
  budget: 20_000_000n,
  onPayment: ({ transaction, paid }) => console.log(transaction, paid),
});

try {
  const response = await paidFetch("https://pq402.com/api/v1/demo/protected");
  console.log(response.status, paidFetch.budget());
} catch (error) {
  if (!(error instanceof Pq402AgentError)) throw error;
  // Pay again only if this is "no".
  console.log(error.code, error.paid);
}`;

export const encryptResponse = `import { decodeKemPublicKey, encryptPaidResponse, HEADER_PQ402_KEM_PUBLIC_KEY } from "@pq402xyz/sdk";
import { withPQ402, type RouteContext } from "@pq402xyz/sdk/next";

const paid = withPQ402(
  { price: "0.001 SOL", asset: "SOL", recipient: "YOUR_SOLANA_ADDRESS" },
  async (request, { payment }) => {
    const body = JSON.stringify({ report: "paid content" });
    const key = request.headers.get(HEADER_PQ402_KEM_PUBLIC_KEY);
    if (!key) return new Response(body, { headers: { "content-type": "application/json" } });
    const encrypted = await encryptPaidResponse({
      publicKey: decodeKemPublicKey(key), receiptId: payment.receipt.hash, body,
    });
    return Response.json({ encrypted, receipt: payment.receipt });
  },
);

/** Refuses a malformed key before the payment is taken. */
async function handler(request: Request, context: RouteContext) {
  const key = request.headers.get(HEADER_PQ402_KEM_PUBLIC_KEY);
  try {
    if (key) decodeKemPublicKey(key);
  } catch {
    return Response.json({ error: "invalid_kem_public_key" }, { status: 400 });
  }
  return paid(request, context);
}

export { handler as GET, handler as POST };`;

export const portableWebhook = `import {
  HEADER_PQ402_SIGNATURE, HEADER_PQ402_TIMESTAMP, verifyPQ402Webhook, type CheckoutEvent,
} from "@pq402xyz/sdk";

const received = new Set<string>(); // In production, use your database.

export async function POST(request: Request) {
  const rawBody = await request.text(); // The exact text that was signed.
  const result = await verifyPQ402Webhook({
    rawBody,
    signature: request.headers.get(HEADER_PQ402_SIGNATURE),
    timestamp: request.headers.get(HEADER_PQ402_TIMESTAMP),
    publicKey: process.env.PQ402_RECEIPT_KEY!, // From your settings, never from the request.
    seen: (eventId) => received.size === received.add(eventId).size,
  });
  if (!result.valid) {
    // A repeated event is genuine, so answer it with a 2xx status.
    const status = result.reason === "duplicate_event" ? 200 : 400;
    return Response.json({ error: result.reason }, { status });
  }

  const event = JSON.parse(rawBody) as CheckoutEvent;
  console.log(result.eventId, event.type);
  return new Response(null, { status: 204 });
}`;

export const ownFacilitator = `import { createFacilitator, nextPaywall, RedisRestPaymentStore } from "@pq402xyz/sdk";

// Reads its keys from PQ402_MLDSA44_SEED and PQ402_MLDSA65_SEED.
const facilitator = createFacilitator({
  payTo: "YOUR_SOLANA_ADDRESS",
  store: new RedisRestPaymentStore({ url: process.env.REDIS_REST_URL!, token: process.env.REDIS_REST_TOKEN! }),
});

const handler = nextPaywall(() => Response.json({ report: "paid content" }), {
  priceLamports: 1_000_000,
  facilitator,
});

export const GET = handler;
export const POST = handler;`;

export const exactFacilitator = `import { RedisRestPaymentStore } from "@pq402xyz/sdk";
import { createExactFacilitator, EXACT_USDC, NETWORK_SOLANA_MAINNET } from "@pq402xyz/sdk/x402";

export const facilitator = createExactFacilitator({
  network: NETWORK_SOLANA_MAINNET,
  feePayer: Uint8Array.from(JSON.parse(process.env.FEE_PAYER_SECRET!)), // the 64 numbers from solana-keygen. Keep little SOL on it
  rpcUrl: process.env.MAINNET_RPC_URL!,
  payTo: ["YOUR_MAINNET_WALLET"], // the sellers you pay fees for
  assets: { [EXACT_USDC[NETWORK_SOLANA_MAINNET]]: 10_000n }, // no payments under 0.01 USDC
  feeBudget: { lamports: 20_000_000n }, // at most 0.02 SOL a day
  store: new RedisRestPaymentStore({
    url: process.env.REDIS_REST_URL!,
    token: process.env.REDIS_REST_TOKEN!,
  }),
});`;

/** Its facilitator.ts is the sample above. */
export const exactFacilitatorServer = `import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { bodyLimit } from "hono/body-limit";
import { facilitator } from "./facilitator.js";

const { network, feePayer } = facilitator;
const app = new Hono();
app.use(bearerAuth({ token: process.env.FACILITATOR_TOKEN! })); // only for your own paywalls
app.use(bodyLimit({ maxSize: 131_072 }));
app.get("/supported", async (c) => {
  const kinds = (await facilitator.isReady()) ? [facilitator.supported()] : []; // no offer while it can't settle
  return c.json({ kinds, extensions: [], signers: { [network]: [feePayer] } });
});
app.post("/verify", async (c) => c.json(await facilitator.verify(await c.req.json())));
app.post("/settle", async (c) => c.json(await facilitator.settle(await c.req.json())));

serve({ fetch: app.fetch, port: 3001 });`;

export const exactFacilitatorClient = `import { NETWORK_SOLANA_MAINNET, standardExact } from "@pq402xyz/sdk/x402";

export const exact = standardExact({
  network: NETWORK_SOLANA_MAINNET,
  amount: 10_000, // 0.01 USDC
  payTo: "YOUR_MAINNET_WALLET",
  facilitatorUrl: "https://facilitator.example", // your own server
  fetch: (url, init) => {
    const headers = new Headers(init?.headers);
    headers.set("authorization", \`Bearer \${process.env.FACILITATOR_TOKEN}\`);
    return fetch(url, { ...init, headers });
  },
});`;

export const readTransaction = `import {
  base58Encode, base64ToBytes, computeTransactionId, findSystemTransfer, parseTransactionV2, verifyTypedSignature,
} from "@pq402xyz/sdk";

/** Takes a TransactionV2 in base64, such as paymentPayload.payload.transaction. */
export function describe(transaction: string) {
  const parsed = parseTransactionV2(base64ToBytes(transaction));
  const transfer = findSystemTransfer(parsed);
  return {
    id: computeTransactionId(parsed.wire),
    signers: parsed.signatures.map((_, index) => ({
      address: base58Encode(parsed.addresses[index]!),
      signed: verifyTypedSignature(parsed, index),
    })),
    lamports: transfer?.lamports ?? null,
  };
}`;

export const openDialog = `import { openCheckout } from "@pq402xyz/sdk/react";

export function buy(linkId: string) {
  return openCheckout(linkId, {
    // For the interface only. Deliver when your server gets the signed webhook.
    onSuccess: (receipt) => console.log("Reported as paid", receipt.id),
    onClose: () => console.log("Closed"),
  });
}`;
