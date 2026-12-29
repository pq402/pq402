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

// The checkouts you created, and whether they are paid. In production, use your database.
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

// The checkouts you created, and whether they are paid. In production, use your database.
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

/** The server that runs a Request and Response handler on Node.js. */
export const standardInstall = `npm install @pq402xyz/sdk @hono/node-server`;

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

export const paywallByHand = `import {
  PQ402_API_BASE, verifyReceipt, X402_VERSION,
  type PaymentPayload, type PaymentRequirements, type SettleResult,
} from "@pq402xyz/sdk";

/** \`requirements\` are the terms from your own 402 answer. Never take them from the buyer. */
export async function takePayment(payment: PaymentPayload, requirements: PaymentRequirements, url: string) {
  const response = await fetch(\`\${PQ402_API_BASE}/settle\`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      x402Version: X402_VERSION,
      paymentPayload: { ...payment, resource: { url } },
      paymentRequirements: requirements,
    }),
  });
  const settled = (await response.json()) as SettleResult;
  if (!settled.success) return { paid: false as const, reason: settled.errorReason, transaction: settled.transaction };

  const { network, asset, payTo, amount } = requirements;
  const checked = verifyReceipt(settled.receipt, { network, asset, payTo, minAmount: amount, resource: url });
  if (!checked.valid) return { paid: false as const, reason: checked.reason, transaction: settled.transaction };
  return { paid: true as const, receipt: checked.receipt }; // Only now serve the content.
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
