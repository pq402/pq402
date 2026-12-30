/** Code for checkout, embed, webhooks, paywalls and receipt-access. Each one is a whole module that compiles against @pq402xyz/sdk. */

/** /docs/checkout */
export const linkOptions = `import { createPaymentLink } from "@pq402xyz/sdk";

const { link, url } = await createPaymentLink({
  mode: "product",
  merchantName: "Example Shop",
  title: "Quarterly report",
  network: "solana-edgenet-pq",
  asset: "SOL",
  payTo: "YOUR_SOLANA_ADDRESS",
  lineItems: [{ description: "Report, PDF", quantity: 1, unitAmount: "20000000" }],

  // 90% to you, 10% to a co-author, in one transaction.
  splits: [
    { payTo: "YOUR_SOLANA_ADDRESS", bps: 9_000 },
    { payTo: "CO_AUTHOR_SOLANA_ADDRESS", bps: 1_000 },
  ],
  promoCodes: [
    { code: "LAUNCH20", percentBps: 2_000 }, // 20% off
    { code: "FRIEND", amountOff: "5000000" }, // 0.005 SOL off
  ],
  customerFields: { email: "required", reference: "optional" },
  fulfillment: { kind: "url", label: "Download the PDF", value: "https://shop.example/files/report-7f3a" },
  webhookUrl: "https://shop.example/api/pq402",
  redirectUrl: "https://shop.example/thanks",
}, { merchantToken: process.env.PQ402_MERCHANT_TOKEN! });

console.log(link.id, url);`;

export const replaceFulfillment = `import { setFulfillment } from "@pq402xyz/sdk";

const checkout = await setFulfillment(
  "pl_YOUR_LINK_ID",
  { kind: "url", label: "Download the PDF", value: "https://shop.example/files/report-v2-c41d" },
  { merchantToken: process.env.PQ402_MERCHANT_TOKEN! },
);
console.log(checkout.fulfillment); // The kind and label. The value can't be read back.`;

export const pauseLink = `curl https://pq402.com/api/v1/pay/links/pl_YOUR_LINK_ID \\
  -H "Authorization: Bearer $PQ402_MERCHANT_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{ "status": "paused" }'`;

export const buyMainnet = `import {
  CheckoutError, deriveMlDsa65Keypair, hexToBytes, mainnetWalletFromSecretKey, payCheckout,
} from "@pq402xyz/sdk";

// Real money. Mainnet transfers settle with Ed25519 today; ML-DSA-65
// signs the payment authorization and archival receipt.
try {
  const paid = await payCheckout("https://pq402.com/pay/pl_YOUR_LINK_ID", {
    wallet: mainnetWalletFromSecretKey(hexToBytes(process.env.MAINNET_SECRET_KEY!)),
    authorizationKey: deriveMlDsa65Keypair(hexToBytes(process.env.AUTHORIZATION_SEED!)),
    maxUsdc: 25_000_000n, // at most 25 USDC
    customer: { email: "buyer@example.com" }, // only if the checkout asks for it
  });
  console.log(paid.id, paid.order.title, paid.fulfillment?.value);
} catch (error) {
  if (error instanceof CheckoutError && error.paid === "unknown") {
    // It may have gone through. Look it up before you pay again.
    console.error(error.code, error.payment?.transaction);
  }
  throw error;
}`;

/** /docs/webhooks */
export const webhookHono = `import { Hono } from "hono";
import { verifySettlementWebhook, type CheckoutEvent } from "@pq402xyz/sdk";

// Stands in for your database, and starts empty. Save session.id there when you create a checkout.
// Without it, nothing is delivered.
export const checkouts = new Map<string, { orderId: string; paid: boolean }>();

const app = new Hono();

app.post("/api/pq402", async (c) => {
  const body = await c.req.text(); // The exact text that was signed.
  const checked = await verifySettlementWebhook({
    body,
    headers: c.req.raw.headers,
    publicKey: process.env.PQ402_RECEIPT_KEY!,
  });
  if (!checked.valid) return c.json({ error: checked.reason }, 400);

  const event = JSON.parse(body) as CheckoutEvent;
  if (event.type === "payment.settled" && !event.data.duplicate) {
    const checkout = checkouts.get(event.data.checkoutId);
    if (checkout && !checkout.paid) {
      checkout.paid = true;
      console.log("Deliver", checkout.orderId);
    }
  }
  return c.body(null, 204);
});

export default app;`;

export const webhookExpress = `import express from "express";
import { verifySettlementWebhook, type CheckoutEvent } from "@pq402xyz/sdk";

// Stands in for your database, and starts empty. Save session.id there when you create a checkout.
// Without it, nothing is delivered.
export const checkouts = new Map<string, { orderId: string; paid: boolean }>();

const app = express();

// express.raw keeps the exact bytes. Add this route before any app.use(express.json()).
app.post("/api/pq402", express.raw({ type: "application/json" }), async (req, res) => {
  // Without a JSON body there are no bytes to check.
  if (!Buffer.isBuffer(req.body)) {
    res.status(400).json({ error: "invalid_body" });
    return;
  }
  const checked = await verifySettlementWebhook({
    body: req.body,
    headers: req.headers,
    publicKey: process.env.PQ402_RECEIPT_KEY!,
  });
  if (!checked.valid) {
    res.status(400).json({ error: checked.reason });
    return;
  }

  const event = JSON.parse(req.body.toString("utf8")) as CheckoutEvent;
  if (event.type === "payment.settled" && !event.data.duplicate) {
    const checkout = checkouts.get(event.data.checkoutId);
    if (checkout && !checkout.paid) {
      checkout.paid = true;
      console.log("Deliver", checkout.orderId);
    }
  }
  res.status(204).end();
});

app.listen(3000);`;

export const webhookLink = `import { verifyPQ402Webhook, type CheckoutEvent } from "@pq402xyz/sdk";

const LINK_ID = "pl_YOUR_LINK_ID";
const delivered = new Set<string>(); // In production, a table with a unique event ID.

export async function POST(request: Request) {
  const rawBody = await request.text();
  const checked = await verifyPQ402Webhook({
    rawBody,
    signature: request.headers.get("X-PQ402-Signature"),
    timestamp: request.headers.get("X-PQ402-Timestamp"),
    publicKey: process.env.PQ402_RECEIPT_KEY!,
  });
  if (!checked.valid) return Response.json({ error: checked.reason }, { status: 400 });

  const event = JSON.parse(rawBody) as CheckoutEvent;
  // A link is paid many times, so count each event once instead of each checkout.
  if (event.type === "payment.settled" && event.checkoutId === LINK_ID && !event.data.duplicate && !delivered.has(event.eventId)) {
    delivered.add(event.eventId);
    console.log("Deliver to", event.data.customer?.email, event.txId);
  }
  return new Response(null, { status: 204 });
}`;

export const webhookKeys = `import { bytesToBase64, deriveMlDsa65Keypair, randomWalletSeed } from "@pq402xyz/sdk";

const { publicKey, secretKey } = deriveMlDsa65Keypair(randomWalletSeed());
console.log("WEBHOOK_SECRET_KEY, for the sender only:", bytesToBase64(secretKey));
console.log("WEBHOOK_PUBLIC_KEY, for the receiver:", bytesToBase64(publicKey));`;

export const webhookTest = `curl https://pq402.com/api/v1/pay/webhooks/test \\
  -H "Authorization: Bearer $PQ402_MERCHANT_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{ "checkoutId": "pl_YOUR_LINK_ID" }'`;

export const webhookRetry = `curl https://pq402.com/api/v1/pay/webhooks/retry \\
  -H "Authorization: Bearer $PQ402_MERCHANT_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{ "paymentId": "RECEIPT_ID" }'`;

export const webhookEvent = `{
  "id": "evt_…",
  "eventId": "evt_…",
  "type": "payment.settled",
  "createdAt": "2026-12-26T12:00:00.000Z",
  "timestamp": "2026-12-26T12:00:00.000Z",
  "checkoutId": "cs_…",
  "network": "solana-edgenet-pq",
  "txId": "…",
  "amount": "2000000",
  "asset": "SOL",
  "payer": "…",
  "recipient": "…",
  "receipt": { "fields": { … }, "signature": "…", "publicKey": "…", "hash": "…" },
  "data": {
    "checkoutId": "cs_…",
    "orderId": "1042",
    "duplicate": false,
    "customer": { "email": "buyer@example.com", "salt": "…" },
    "order": { "v": 1, "title": "Quarterly report", "total": "2000000", … },
    "receipt": { … },
    "credit": null
  }
}`;

/** /docs/paywalls */
export const paywallMainnet = `// app/api/report/route.ts
import { withPQ402 } from "@pq402xyz/sdk/next";

const handler = withPQ402({
  price: "0.25",
  asset: "USDC",
  recipient: "YOUR_MAINNET_WALLET",
  network: "solana-mainnet-bridge", // real money
  origin: "https://shop.example",
}, (_request, { payment }) =>
  Response.json({ report: "paid content", paidBy: payment.receipt.fields.payer }));

export { handler as GET, handler as POST };`;

export const paywallExact = `// app/api/report/route.ts
import { nextPaywall, PQ402_API_BASE } from "@pq402xyz/sdk";
import { NETWORK_SOLANA_MAINNET, standardExact } from "@pq402xyz/sdk/x402";

const payTo = "YOUR_MAINNET_WALLET"; // it needs a USDC account already

const handler = nextPaywall(async () => Response.json({ report: "paid content" }), {
  // PQ402's own offer
  networks: ["solana-mainnet-bridge"], // real money
  priceUsdc: 10_000, // 0.01 USDC
  payTo,
  facilitatorUrl: PQ402_API_BASE,
  // For clients of standard x402
  exact: standardExact({
    network: NETWORK_SOLANA_MAINNET,
    amount: 10_000, // 0.01 USDC
    payTo,
    facilitatorUrl: "https://facilitator.example", // your x402 facilitator
  }),
});

export { handler as GET, handler as POST };`;

export const paywallExactOnly = `// app/api/report/route.ts
import { nextPaywall } from "@pq402xyz/sdk";
import { NETWORK_SOLANA_MAINNET, standardExact } from "@pq402xyz/sdk/x402";

const handler = nextPaywall(async () => Response.json({ report: "paid content" }), {
  networks: [], // no PQ402 offer
  exact: standardExact({
    network: NETWORK_SOLANA_MAINNET,
    amount: 10_000, // 0.01 USDC
    payTo: "YOUR_MAINNET_WALLET",
    facilitatorUrl: "https://facilitator.example",
  }),
});

export { handler as GET, handler as POST };`;

/** The server that runs a Request and Response handler on Node.js. */
export const standardInstall = `npm install @pq402xyz/sdk @hono/node-server`;
/** Version 2 of the server needs Node.js 22.12. Version 1 needs Hono 4 next to it. */
export const standardInstallNode20 = `npm install @pq402xyz/sdk hono@4 @hono/node-server@1`;

export const paywallBasePath = `import { withPQ402 } from "@pq402xyz/sdk/next";

const handler = withPQ402({
  price: "0.001",
  asset: "SOL",
  recipient: "YOUR_SOLANA_ADDRESS",
  origin: "https://example.com",
  basePath: "/shop", // as in next.config, from SDK 0.10.2
}, () => Response.json({ report: "paid content" }));

export { handler as GET, handler as POST };`;

export const paywallCors = `import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { pq402Middleware, type PQ402Variables } from "@pq402xyz/sdk/hono";

const app = new Hono<{ Variables: PQ402Variables }>();

// First CORS, so that preflights, prices and errors have its headers too.
app.use("/report", cors({
  origin: "https://app.example",
  allowMethods: ["GET", "POST"],
  allowHeaders: ["Content-Type", "PAYMENT-SIGNATURE"],
  exposeHeaders: ["PAYMENT-REQUIRED", "PAYMENT-RESPONSE", "X-PQ402-RECEIPT", "X-PQ402-TRANSACTION"],
}));
app.use("/report", pq402Middleware({ price: "0.001", asset: "SOL", recipient: "YOUR_SOLANA_ADDRESS" }));
app.on(["GET", "POST"], "/report", (c) => c.json({ transaction: c.get("payment").settle.transaction }));

serve({ fetch: app.fetch, port: 3000 });`;

export const paywallStandard = `import { serve } from "@hono/node-server";
import { PQ402_API_BASE, withPq402Paywall } from "@pq402xyz/sdk";

const report = withPq402Paywall(
  (_request, { settle }) => Response.json({ report: "paid content", transaction: settle.transaction }),
  {
    priceLamports: 1_000_000, // 0.001 SOL
    payTo: "YOUR_SOLANA_ADDRESS",
    facilitatorUrl: PQ402_API_BASE,
  },
);

function handle(request: Request) {
  if (new URL(request.url).pathname === "/report") return report(request);
  return new Response("Not found", { status: 404 });
}

// Runs it on Node.js.
serve({ fetch: handle, port: 3000 });`;

export const paywallRefusals = `import { withPQ402 } from "@pq402xyz/sdk/next";

// The text comes from another server, so only plain characters are printed, and not too many.
const warn = (label: string, details: object) =>
  console.warn(label, JSON.stringify(details).replace(/[^ -~]/g, "?").slice(0, 600));

const logRefusals: typeof fetch = async (input, init) => {
  const settling = String(input).endsWith("/settle");
  const response = await fetch(input, init).catch((error: unknown) => {
    if (settling) warn("No answer, may have settled:", { error: String(error) });
    throw error;
  });
  if (settling) {
    const answer = await response.clone().json().catch(() => null);
    const { success, errorReason, errorMessage, transaction } = answer ?? {};
    if (success === false && errorReason && typeof errorReason === "string") warn("Not settled:", { errorReason, errorMessage, transaction });
    else if (success !== true) warn("Unclear answer, may have settled:", { status: response.status });
  }
  return response;
};

const handler = withPQ402(
  { price: "0.001", asset: "SOL", recipient: "YOUR_SOLANA_ADDRESS", fetch: logRefusals },
  () => Response.json({ report: "paid content" }),
);

export { handler as GET, handler as POST };`;

export const paywallOwnFacilitator = `import { createFacilitator, nextPaywall, RedisRestPaymentStore } from "@pq402xyz/sdk";

// Its keys come from PQ402_MLDSA44_SEED and PQ402_MLDSA65_SEED: base64 of 32 random bytes each.
const facilitator = createFacilitator({
  store: new RedisRestPaymentStore({
    url: process.env.REDIS_REST_URL!,
    token: process.env.REDIS_REST_TOKEN!,
  }),
});

const handler = nextPaywall(async () => Response.json({ report: "paid content" }), {
  priceLamports: 1_000_000,
  payTo: "YOUR_SOLANA_ADDRESS",
  facilitator,
});

export const GET = handler;
export const POST = handler;`;

export const fastifyInstall = `npm install @pq402xyz/sdk fastify`;

export const paywallFastify = `import Fastify from "fastify";
import { PQ402_API_BASE, withPq402Paywall } from "@pq402xyz/sdk";

const origin = "https://shop.example"; // this server, as buyers see it
const report = withPq402Paywall(
  (_request, { settle }) => Response.json({ report: "paid content", transaction: settle.transaction }),
  { priceLamports: 1_000_000, payTo: "YOUR_SOLANA_ADDRESS", facilitatorUrl: PQ402_API_BASE, origin },
);

const app = Fastify();
app.route({
  method: ["GET", "POST"],
  url: "/report",
  exposeHeadRoute: false, // Otherwise Fastify adds HEAD, and a HEAD request with a payment would be charged.
  handler: (req) => report(new Request(new URL(req.url, origin), {
    method: req.method,
    headers: req.headers as Record<string, string>,
    // Fastify has parsed the payment already.
    body: req.method === "POST" ? JSON.stringify(req.body) : undefined,
  })),
});

app.listen({ port: 3000 });`;

export const paywallNode = `import { createServer } from "node:http";
import { getRequestListener } from "@hono/node-server";
import { PQ402_API_BASE, withPq402Paywall } from "@pq402xyz/sdk";

// Turns a Request and Response handler into one for node:http.
const report = getRequestListener(withPq402Paywall(
  (_request, { settle }) => Response.json({ report: "paid content", transaction: settle.transaction }),
  {
    priceLamports: 1_000_000,
    payTo: "YOUR_SOLANA_ADDRESS",
    facilitatorUrl: PQ402_API_BASE,
    origin: "https://shop.example", // this server, as buyers see it
  },
));

createServer((req, res) => {
  // Only these two. A HEAD request with a payment would be charged.
  const allowed = req.method === "GET" || req.method === "POST";
  if (allowed && req.url?.split("?")[0] === "/report") return void report(req, res);
  res.writeHead(404).end("Not found");
}).listen(3000);`;

export const paywallTerms = `import {
  EdgenetRpc, PQ402_API_BASE, X402_VERSION,
  type FacilitatorStatus, type PaymentRequired,
} from "@pq402xyz/sdk";

/** The body of your 402 answer. \`url\` is the address that buyers call. */
export async function paymentTerms(url: string): Promise<PaymentRequired> {
  const response = await fetch(\`\${PQ402_API_BASE}/status\`);
  const { facilitator, receiptPublicKey } = (await response.json()) as FacilitatorStatus;
  const { blockhash } = await new EdgenetRpc().getLatestBlockhash();
  return {
    x402Version: X402_VERSION,
    error: "PAYMENT-SIGNATURE header is required",
    resource: { url },
    accepts: [{
      scheme: "exact",
      network: "solana-edgenet-pq",
      asset: "SOL",
      amount: "1000000", // 0.001 SOL
      payTo: "YOUR_SOLANA_ADDRESS",
      maxTimeoutSeconds: 60,
      extra: {
        feePayer: facilitator.address,
        feePayerPublicKey: facilitator.publicKey,
        feePayerBump: facilitator.bump,
        recentBlockhash: blockhash,
        receiptPublicKey,
      },
    }],
  };
}`;

export const paywallByHand = `import {
  base64ToBytes, encodeHeaderJson, parseTransactionV2, PQ402_API_BASE, transactionIdHex, verifyReceipt, X402_VERSION,
  type PaymentPayload, type PaymentRequirements, type SettleResult,
} from "@pq402xyz/sdk";

/** The ID of the transaction that the buyer sent. It comes from the payment, not from the facilitator's answer. */
function transactionOf(payment: PaymentPayload): string | null {
  try {
    return transactionIdHex(parseTransactionV2(base64ToBytes(payment.payload.transaction!)).message);
  } catch {
    return null;
  }
}

/** \`requirements\` is the offer from your own terms. Never take it from the buyer. */
export async function takePayment(payment: PaymentPayload, requirements: PaymentRequirements, url: string) {
  const transaction = transactionOf(payment);
  // Nothing has been sent yet.
  if (!transaction) return { result: "refused" as const, reason: "invalid_payload", transaction };

  const answer = (await fetch(\`\${PQ402_API_BASE}/settle\`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      x402Version: X402_VERSION,
      paymentPayload: { ...payment, resource: { url } },
      paymentRequirements: requirements,
    }),
    signal: AbortSignal.timeout(90_000),
  }).then((response) => response.json()).catch(() => null)) as SettleResult | null;

  // Only a refusal with a reason is one. Without a clear answer, the payment may have settled.
  if (answer?.success === false && answer.errorReason && typeof answer.errorReason === "string") {
    return { result: "refused" as const, reason: answer.errorReason, transaction };
  }
  if (answer?.success !== true) return { result: "unclear" as const, transaction };

  // The payment was taken. The receipt has to prove it, and name the buyer's transaction.
  const { receipt, ...settled } = answer;
  const { network, asset, payTo, amount } = requirements;
  const checked = verifyReceipt(receipt, { network, asset, payTo, minAmount: amount, resource: url });
  if (!checked.valid) return { result: "unproven" as const, reason: checked.reason, transaction };
  if (settled.transaction !== transaction || checked.receipt.fields.transaction !== transaction) {
    return { result: "unproven" as const, reason: "transaction_mismatch", transaction };
  }

  // Only now serve the content, with these headers.
  const headers = {
    "PAYMENT-RESPONSE": encodeHeaderJson({ ...settled, receiptHash: checked.receipt.hash }),
    "X-PQ402-RECEIPT": encodeHeaderJson(checked.receipt),
    "X-PQ402-TRANSACTION": transaction,
  };
  return { result: "paid" as const, receipt: checked.receipt, transaction, headers };
}`;

/** /docs/receipt-access */
export const accessHono = `import { Hono } from "hono";
import { requireReceipt, type ReceiptVariables } from "@pq402xyz/sdk/hono";

const app = new Hono<{ Variables: ReceiptVariables }>();

app.get("/api/download", requireReceipt({
  origin: "https://shop.example", // this server, as buyers see it
  payTo: "YOUR_SOLANA_ADDRESS",
  network: "solana-edgenet-pq",
  asset: "SOL",
  minAmount: 1_000_000, // 0.001 SOL
  resource: "https://shop.example/api/report", // what they paid for
}), (c) =>
  c.json({ file: "paid content", paidBy: c.get("receiptAccess").receipt.fields.payer }));

export default app;`;

export const accessExpress = `import express from "express";
import { requireReceipt, type ReceiptAccess } from "@pq402xyz/sdk/express";

const app = express();

app.get("/api/download", requireReceipt({
  origin: "https://shop.example", // this server, as buyers see it
  payTo: "YOUR_SOLANA_ADDRESS",
  network: "solana-edgenet-pq",
  asset: "SOL",
  minAmount: 1_000_000, // 0.001 SOL
  resource: "https://shop.example/api/report", // what they paid for
}), (_req, res) => {
  const { receipt } = res.locals.receiptAccess as ReceiptAccess;
  res.json({ file: "paid content", paidBy: receipt.fields.payer });
});

app.listen(3000);`;

export const accessBridge = `import {
  createReceiptProof, type MlDsaKeypair, type SignedBridgeAuthorization, type SignedDeliveryReceipt,
} from "@pq402xyz/sdk";

/** What you saved when you paid. The authorization is payment.payload.payload.authorization. */
export interface SavedPurchase {
  receipt: SignedDeliveryReceipt;
  authorization: SignedBridgeAuthorization;
  authorizationKey: MlDsaKeypair;
}

export function download({ receipt, authorization, authorizationKey }: SavedPurchase) {
  const url = "https://shop.example/api/download";
  const headers = createReceiptProof({ receipt, authorization, key: authorizationKey, url });
  return fetch(url, { headers, redirect: "error" });
}`;

export const accessStore = `import { RedisRestPaymentStore } from "@pq402xyz/sdk";
import { requireReceipt } from "@pq402xyz/sdk/next";

export const GET = requireReceipt({
  origin: "https://shop.example",
  payTo: "YOUR_SOLANA_ADDRESS",
  network: "solana-edgenet-pq",
  asset: "SOL",
  minAmount: 1_000_000,
  resource: "https://shop.example/api/report",
  // One store for every server, so each proof works once in total.
  nonceStore: new RedisRestPaymentStore({
    url: process.env.REDIS_REST_URL!,
    token: process.env.REDIS_REST_TOKEN!,
    prefix: "shop:receipt-proof:",
  }),
}, () => Response.json({ file: "paid content" }));`;

export const checkOnly = `import { verifyReceipt } from "@pq402xyz/sdk";

export function checkPayment(untrusted: unknown) {
  const checked = verifyReceipt(untrusted, {
    payTo: "YOUR_SOLANA_ADDRESS",
    network: "solana-edgenet-pq",
    asset: "SOL",
    minAmount: 1_000_000,
  });
  if (!checked.valid) throw new Error(checked.reason);
  return checked.receipt.fields; // It doesn't say who sent it to you.
}`;
