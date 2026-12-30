/** Code shown on /docs. test/snippets.test.ts type-checks every TypeScript snippet against the SDK. */
export const install = 'npm install @pq402xyz/sdk';
export const installSource = `git clone https://github.com/pq402/pq402
cd pq402
pnpm install
pnpm --filter @pq402xyz/sdk build

# then, from your own project
npm install /path/to/pq402/packages/sdk`;

export const keygen = `npx @pq402xyz/sdk keygen`;

export const pay = `import {
  agentFromKeypair, base58Encode, createPq402Client,
  deriveMlDsa44Keypair, HEADER_PQ402_RECEIPT, HEADER_PQ402_TRANSACTION,
  PQ402_API_BASE, randomWalletSeed, verifyReceipt,
} from "@pq402xyz/sdk";

// A new wallet. Save the seed if you want to use it again.
const agent = agentFromKeypair(deriveMlDsa44Keypair(randomWalletSeed()));

// Fund it with test SOL.
await fetch(\`\${PQ402_API_BASE}/demo/faucet\`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ address: base58Encode(agent.address) }),
});

// Works like fetch. A 402 is paid and the request is retried.
const client = createPq402Client({ keys: { agent } });
const response = await client.fetch(\`\${PQ402_API_BASE}/demo/protected\`);
console.log(response.status, response.headers.get(HEADER_PQ402_TRANSACTION));

// Check the receipt on your computer. PQ402's key is built in.
const checked = verifyReceipt(response.headers.get(HEADER_PQ402_RECEIPT), {
  network: "solana-edgenet-pq", asset: "SOL", minAmount: 1_000,
});
console.log(checked.valid ? "The receipt is valid" : checked.reason);`;

export const charge = `// app/api/report/route.ts
import { nextPaywall, PQ402_API_BASE } from "@pq402xyz/sdk";

const handler = nextPaywall(
  async () => Response.json({ report: "paid content" }),
  {
    priceLamports: 1_000_000, // 0.001 SOL
    payTo: "YOUR_SOLANA_ADDRESS",
    facilitatorUrl: PQ402_API_BASE,
  },
);

// Payments are too large for a header, so they arrive by POST.
export const GET = handler;
export const POST = handler;`;

export const verifyReceipt = `import { base64ToBytes, PQ402_API_BASE, verifyDeliveryReceipt } from "@pq402xyz/sdk";
import type { SignedDeliveryReceipt } from "@pq402xyz/sdk";

export async function isGenuine(receipt: SignedDeliveryReceipt) {
  const status = await (await fetch(\`\${PQ402_API_BASE}/status\`)).json();
  // Pass the published key. Without it, any key would be accepted.
  return verifyDeliveryReceipt(receipt, base64ToBytes(status.receiptPublicKey)).valid;
}`;

export const accessServer = `// app/api/download/route.ts
import { requireReceipt } from "@pq402xyz/sdk/next";

export const GET = requireReceipt(
  {
    origin: "https://shop.example", // this server, as buyers see it
    payTo: "YOUR_SOLANA_ADDRESS",
    network: "solana-edgenet-pq",
    asset: "SOL",
    minAmount: 1_000_000, // 0.001 SOL
    resource: "https://shop.example/api/report", // what they paid for
    maxAgeSeconds: 30 * 24 * 60 * 60, // leave out for lasting access
  },
  (_request, { receiptAccess }) =>
    Response.json({ file: "paid content", paidBy: receiptAccess.receipt.fields.payer }),
);`;

export const accessClient = `import { createReceiptProof } from "@pq402xyz/sdk";
import type { SignedDeliveryReceipt, TxV2Signer } from "@pq402xyz/sdk";

// agent is the wallet that paid. A proof is good for one request.
export function download(receipt: SignedDeliveryReceipt, agent: TxV2Signer) {
  const url = "https://shop.example/api/download";
  return fetch(url, { headers: createReceiptProof({ receipt, key: agent, url }), redirect: "error" });
}`;

export const agentTool = `import {
  agentFromKeypair, deriveMlDsa44Keypair, hexToBytes, PaymentLimitError, preparePayment, sendPayment,
} from "@pq402xyz/sdk";

const signer = agentFromKeypair(deriveMlDsa44Keypair(hexToBytes(process.env.AGENT_SEED!)));

const ALLOWED_HOSTS = new Set(["pq402.com"]);

// Give this definition to your model as a tool.
export const paidFetchTool = {
  name: "paid_fetch",
  description:
    "Fetch a URL that may cost money. Pays HTTP 402 requests in test SOL.",
  input_schema: {
    type: "object",
    properties: { url: { type: "string", description: "Full https URL" } },
    required: ["url"],
  },
} as const;

// Run this when the model calls the tool. The limits are enforced here, in your code.
export async function paidFetch({ url }: { url: string }) {
  const target = new URL(url);
  if (target.protocol !== "https:" || !ALLOWED_HOSTS.has(target.hostname)) {
    return { error: "host_not_allowed" };
  }

  const first = await fetch(target, { redirect: "error" });
  if (first.status !== 402) return { status: first.status, body: await first.text() };

  let payment;
  try {
    // Signs, but sends nothing to the seller. A higher price throws before that.
    payment = await preparePayment(target, first, { signer, maxLamports: 10_000n });
  } catch (error) {
    if (!(error instanceof PaymentLimitError)) throw error;
    return { error: "over_budget", price: error.amount.toString() };
  }

  const { transaction } = payment;
  try {
    const { response, receiptProblem } = await sendPayment(payment);
    // Without a valid receipt, nothing proves what became of the payment.
    if (response.ok || receiptProblem === null) {
      return { status: response.status, transaction, receiptProblem, body: await response.text() };
    }
  } catch {
    // The answer was lost. The payment may have gone through.
  }
  return { error: "payment_outcome_unknown", transaction, message: "Don't pay again. Look up the transaction." };
}`;

export const agentPrompt = `You can pay for web requests with the paid_fetch tool.

- Use it only when a URL answers HTTP 402 or the user asks for a paid resource.
- Payments use test SOL on the Solana test network and cannot be undone.
- If a payment fails and returns a transaction ID, do not pay again. Report the ID.
- After a payment, tell the user what was bought and give the transaction ID.

Reference: https://pq402.com/docs
Live terms: https://pq402.com/api/v1/supported`;

export const bridgeCharge = `import { nextPaywall, PQ402_API_BASE } from "@pq402xyz/sdk";

const handler = nextPaywall(async () => Response.json({ report: "paid content" }), {
  networks: ["solana-mainnet-bridge"],
  payTo: "YOUR_MAINNET_WALLET",
  priceUsdc: 250_000, // 0.25 USDC
  priceLamports: 1_000_000, // or 0.001 SOL
  facilitatorUrl: PQ402_API_BASE,
  origin: "https://example.com",
});

export const GET = handler;
export const POST = handler;`;

export const bridge = `import {
  base58Decode, bridgeFetch, deriveMlDsa65Keypair, hexToBytes,
  MainnetRpc, mainnetWalletFromSecretKey,
} from "@pq402xyz/sdk";

// Real money. Mainnet transfers settle with Ed25519 today; ML-DSA-65
// signs the payment authorization and archival receipt.
const { response, receipt, receiptProblem } = await bridgeFetch(
  "https://example.com/report",
  undefined,
  {
    wallet: mainnetWalletFromSecretKey(base58Decode(process.env.MAINNET_SECRET_KEY!)),
    authorizationKey: deriveMlDsa65Keypair(hexToBytes(process.env.BRIDGE_SEED!)),
    rpc: new MainnetRpc({ url: process.env.MAINNET_RPC_URL! }),
    maxUsdc: 500_000n, // at most 0.50 USDC
    maxLamports: 2_000_000n, // or at most 0.002 SOL, plus network fees
  },
);

console.log(response.status, receipt?.fields.transaction, receiptProblem);`;

export const qavvi = `import { bridgeFetch, type BridgePaymentOptions } from "@pq402xyz/sdk";
import { createQavviBridgeReview } from "@pq402xyz/sdk/qavvi";

// Your options hold your wallet, authorization key, RPC server and limits.
export const payReviewed = (
  url: string,
  options: BridgePaymentOptions,
  save: (evidence: unknown) => Promise<void>,
) =>
  bridgeFetch(url, undefined, {
    ...options,
    // Runs before anything is signed. Its digest goes into the authorization and receipt.
    review: createQavviBridgeReview({
      // Keep the evidence private. It proves which review the receipt names.
      onReview: ({ evidence }) => save(evidence),
    }),
  });`;
export const qavviInstall = `npm install @pq402xyz/sdk @qavvi/capsules`;

export const mcpConfig = `{
  "mcpServers": {
    "pq402": {
      "command": "npx",
      "args": ["-y", "@pq402xyz/mcp"]
    }
  }
}`;
/** Cursor's field reference lists "type" as required. The other two clients don't need it. */
export const mcpConfigCursor = `{
  "mcpServers": {
    "pq402": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@pq402xyz/mcp"]
    }
  }
}`;
export const mcpClaudeCode = `claude mcp add pq402 -- npx -y @pq402xyz/mcp`;
/** The name comes first, because --env takes every word after it that isn't an option. */
export const mcpClaudeCodeSettings = `claude mcp add pq402 --env PQ402_MAX_LAMPORTS=1000000 -- npx -y @pq402xyz/mcp`;
export const mcpPrompt = `Pay for https://pq402.com/api/v1/demo/protected and verify the receipt.`;
/** The results are from a live run of @pq402xyz/mcp 0.6.0 on 26 December 2026. "…" marks what was cut. */
export const mcpPayInput = `{
  "url": "https://pq402.com/api/v1/demo/protected"
}`;
export const mcpPayResult = `{
  "outcome": "paid",
  "httpStatus": 200,
  "payment": {
    "transaction": "d28d55309d2baeb6…",
    "network": "solana-edgenet-pq",
    "simulated": false,
    "amount": "1000",
    …
  },
  "receiptValid": true,
  "receipt": {
    "fields": { "transaction": "d28d55309d2baeb6…", "amount": "1000", … },
    "signature": "Sx+H8NbqFB95YM7J…",
    "publicKey": "WzdrncrxH5tWTCE5…",
    "hash": "012f58b0759e72a7…"
  },
  …
}`;
export const mcpVerifyResult = `{
  "result": "trusted",
  "reason": null,
  "simulated": false,
  "signer": "f127eaf78b1c22ab…",
  "fields": {
    "transaction": "d28d55309d2baeb6…",
    "amount": "1000",
    "resource": "https://pq402.com/api/v1/demo/protected",
    "settledAt": "2026-12-26T19:00:02.030Z",
    …
  }
}`;

export const devServer = `npx @pq402xyz/sdk dev`;
export const devPay = `npx @pq402xyz/sdk pay http://localhost:4020/protected`;
/** The three-line paywall on the simulator. */
export const devDropIn = `import { withPQ402 } from "@pq402xyz/sdk/next";

const handler = withPQ402({
  price: "0.001",
  asset: "SOL",
  recipient: "YOUR_SOLANA_ADDRESS",
  // Simulated money. Use it only in development.
  network: "local-sim",
  facilitatorUrl: "http://localhost:4020/api/v1",
}, () => Response.json({ report: "paid content" }));

export { handler as GET, handler as POST };`;

export const devPaywall = `// app/report/route.ts
import { withPq402Paywall } from "@pq402xyz/sdk";

const handler = withPq402Paywall(
  () => Response.json({ report: "Paid content" }),
  {
    priceLamports: 1_000_000,
    payTo: "YOUR_SOLANA_ADDRESS",
    // Simulated money. Use it only in development.
    networks: ["local-sim"],
    facilitatorUrl: "http://localhost:4020/api/v1",
  },
);

export const GET = handler;
export const POST = handler;`;


/** The tabs on /docs, from version 0.7.0. tests/docs-snippets.test.ts runs them. */
export const tabNext = `// app/api/report/route.ts
import { PQ402_API_BASE } from "@pq402xyz/sdk";
import { withPaywall } from "@pq402xyz/sdk/next";

const handler = withPaywall({
  priceLamports: 1_000_000, // 0.001 SOL
  payTo: "YOUR_SOLANA_ADDRESS",
  facilitatorUrl: PQ402_API_BASE,
}, async (_request, { payment }) =>
  Response.json({ report: "paid content", transaction: payment.settle.transaction }));

export const GET = handler;
export const POST = handler;`;

export const honoInstall = `npm install @pq402xyz/sdk hono @hono/node-server`;

/** Hono 5 and version 2 of its server need Node.js 22.12. The SDK also runs on Node.js 20. */
export const honoInstallNode20 = `npm install @pq402xyz/sdk hono@4 @hono/node-server@1`;

export const expressInstall = `npm install @pq402xyz/sdk express`;

export const tabHono = `import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { PQ402_API_BASE } from "@pq402xyz/sdk";
import { paywall, type PaywallVariables } from "@pq402xyz/sdk/hono";

const app = new Hono<{ Variables: PaywallVariables }>();

app.use("/report", paywall({
  priceLamports: 1_000_000, // 0.001 SOL
  payTo: "YOUR_SOLANA_ADDRESS",
  facilitatorUrl: PQ402_API_BASE,
}));
app.all("/report", (c) =>
  c.json({ report: "paid content", transaction: c.get("payment").settle.transaction }));

serve({ fetch: app.fetch, port: 3000 });`;

export const tabExpress = `import express from "express";
import { PQ402_API_BASE } from "@pq402xyz/sdk";
import { paywall } from "@pq402xyz/sdk/express";

const app = express();

app.all("/report", paywall({
  priceLamports: 1_000_000, // 0.001 SOL
  payTo: "YOUR_SOLANA_ADDRESS",
  facilitatorUrl: PQ402_API_BASE,
}));
app.all("/report", (_req, res) => {
  res.json({ report: "paid content", transaction: res.locals.payment.settle.transaction });
});

app.listen(3000);`;

export const tabAgents = `import { agentFromKeypair, deriveMlDsa44Keypair, hexToBytes } from "@pq402xyz/sdk";
import { createPq402Tool } from "@pq402xyz/sdk/agents";

const seed = hexToBytes(process.env.AGENT_SEED!);

export const tool = createPq402Tool({
  signer: agentFromKeypair(deriveMlDsa44Keypair(seed)),
  allowedOrigins: ["https://pq402.com"],
  maxPerCall: 2_000_000n, // lamports of test SOL
  budget: 20_000_000n, // in total, until this process restarts
});

// Give the model the definition that its API expects:
//   Anthropic Messages        tools: [tool.anthropic]
//   OpenAI Responses          tools: [tool.openai]
//   OpenAI Chat Completions   tools: [tool.openaiChat]

// When the model calls the tool, pass on its arguments and return the text.
export async function runTool(args: unknown) {
  return JSON.stringify(await tool.execute(args));
}`;

export const tabKem = `import {
  agentFromKeypair, base64ToBytes, bytesToBase64, bytesToUtf8, createPq402Client,
  decryptPaidResponse, deriveMlDsa44Keypair, generateKemKeypair,
  HEADER_PQ402_KEM_PUBLIC_KEY, hexToBytes, PQ402_API_BASE, verifyDeliveryReceipt,
} from "@pq402xyz/sdk";

const agent = agentFromKeypair(deriveMlDsa44Keypair(hexToBytes(process.env.AGENT_SEED!)));
const client = createPq402Client({ keys: { agent } });

// A new ML-KEM-768 key for each request. The key goes in a header,
// and the client sends the payment in the body.
const { publicKey, secretKey } = generateKemKeypair();
const response = await client.fetch(\`\${PQ402_API_BASE}/paid/solana-snapshot\`, {
  headers: { [HEADER_PQ402_KEM_PUBLIC_KEY]: bytesToBase64(publicKey) },
});
if (!response.ok) throw new Error(\`HTTP \${response.status}\`);
const { encrypted, receipt } = await response.json();

// First check that pq402.com signed the receipt. Then decrypt what is bound to it.
const status = await (await fetch(\`\${PQ402_API_BASE}/status\`)).json();
const { valid } = verifyDeliveryReceipt(receipt, base64ToBytes(status.receiptPublicKey));
if (!valid) throw new Error("The receipt isn't from pq402.com");

const plaintext = await decryptPaidResponse({
  secretKey, receiptId: receipt.hash, envelope: encrypted,
});
console.log(JSON.parse(bytesToUtf8(plaintext)));`;

export const tabSessions = `import {
  agentFromKeypair, createSessionClient, deriveMlDsa44Keypair, hexToBytes,
} from "@pq402xyz/sdk";

const wallet = agentFromKeypair(deriveMlDsa44Keypair(hexToBytes(process.env.AGENT_SEED!)));

// One test network payment is the deposit, and the most the session can spend.
const session = createSessionClient({ wallet });
await session.open({ cap: 1_000_000n }); // 0.001 test SOL

try {
  // Each call carries an ML-DSA-65 voucher for the total spent so far.
  const slot = await session.call("edgenet/slot");
  console.log(slot.result, \`\${slot.lamports} lamports, \${slot.roundTripMs} ms\`);
} finally {
  // Sends the unspent balance back to the wallet.
  const { refunded, refundTransaction } = await session.close();
  console.log(\`\${refunded} lamports refunded\`, refundTransaction);
}`;

export const tabWebhooks = `import { verifySettlementWebhook } from "@pq402xyz/sdk";

const received = new Set<string>(); // In production, use your database.

export async function POST(request: Request) {
  const body = await request.text(); // Read it as text: the signature covers the exact body.
  const result = await verifySettlementWebhook({
    body,
    headers: request.headers,
    // The sender's ML-DSA-65 key in base64, from your settings. Never from the request.
    publicKey: process.env.WEBHOOK_PUBLIC_KEY!,
    // Records the ID and says whether it was already there, so an event counts once.
    seen: (eventId) => received.size === received.add(eventId).size,
  });
  if (!result.valid) return Response.json({ error: result.reason }, { status: 400 });

  console.log(result.eventId, JSON.parse(body));
  return new Response(null, { status: 204 });
}`;

export const webhookSend = `import { base64ToBytes, signSettlementWebhook } from "@pq402xyz/sdk";

export async function notify(url: string, event: object) {
  const body = JSON.stringify(event);
  const { headers } = signSettlementWebhook({
    body, secretKey: base64ToBytes(process.env.WEBHOOK_SECRET_KEY!),
  });
  return fetch(url, {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body,
  });
}`;

/** "Accept payments" on /docs. tests/docs-snippets.test.ts runs these against the real API routes. */
export const sellLink = `import { createPaymentLink } from "@pq402xyz/sdk";

const { url, merchantToken } = await createPaymentLink({
  mode: "product",
  merchantName: "Example Shop",
  title: "Quarterly report",
  network: "solana-edgenet-pq", // or "solana-mainnet-bridge" for real SOL or USDC
  asset: "SOL",
  payTo: "YOUR_SOLANA_ADDRESS",
  // Amounts are whole numbers of the smallest unit: 0.002 test SOL.
  lineItems: [{ description: "Report, PDF", quantity: 1, unitAmount: "2000000" }],
});

console.log("Share this:", url);
// Shown once. It opens your dashboard, so keep it like a password.
console.log("Merchant token:", merchantToken);`;

export const sellSession = `import { createCheckoutSession } from "@pq402xyz/sdk";

/**
 * Run this on your server, with the price from your own database.
 * \`attempt\` is an ID that you save for each try to pay. Reuse it only to repeat a request that got no answer.
 */
export async function startCheckout(order: { id: string; name: string; lamports: number }, attempt: string) {
  const { session, url } = await createCheckoutSession({
    mode: "product",
    merchantName: "Example Shop",
    title: order.name,
    network: "solana-edgenet-pq",
    asset: "SOL",
    payTo: "YOUR_SOLANA_ADDRESS",
    lineItems: [{ description: order.name, quantity: 1, unitAmount: String(order.lamports) }],
    orderId: order.id, // One order can be paid once.
    webhookUrl: "https://shop.example/api/pq402",
    successUrl: "https://shop.example/thanks",
    cancelUrl: "https://shop.example/cart",
  }, {
    merchantToken: process.env.PQ402_MERCHANT_TOKEN!,
    idempotencyKey: \`checkout-\${order.id}-\${attempt}\`,
  });
  // Save session.id with the order. The webhook names it. Then send the buyer to url.
  return { checkoutId: session.id, url };
}`;

export const sellWebhook = `// app/api/pq402/route.ts
import { verifySettlementWebhook, type CheckoutEvent } from "@pq402xyz/sdk";

// Stands in for your database, and starts empty. Save session.id there when you create a checkout.
// Without it, nothing is delivered.
const checkouts = new Map<string, { orderId: string; paid: boolean }>();

export async function POST(request: Request) {
  const body = await request.text(); // The exact text that was signed.
  const checked = await verifySettlementWebhook({
    body,
    headers: request.headers,
    // receiptPublicKey from https://pq402.com/api/v1/status, saved in your settings.
    publicKey: process.env.PQ402_RECEIPT_KEY!,
  });
  if (!checked.valid) return Response.json({ error: checked.reason }, { status: 400 });

  const event = JSON.parse(body) as CheckoutEvent;
  if (event.type === "payment.settled") {
    // Anyone can create a checkout that names your URL. Accept only the ones you created.
    const checkout = checkouts.get(event.data.checkoutId);
    if (checkout && event.data.duplicate) {
      // The order was already paid, a newer session had replaced this one, or the same QR code was paid twice.
      console.log("Don't deliver. Send it back to", event.data.receipt.fields.payer);
    } else if (checkout && !checkout.paid) {
      checkout.paid = true; // The same event can arrive again.
      console.log("Deliver", checkout.orderId, event.data.receipt.fields.transaction);
    }
  }
  return new Response(null, { status: 204 });
}`;

export const sellEmbed = `<script src="https://pq402.com/embed.js" async></script>

<button type="button" data-pq402-link="pl_YOUR_LINK_ID">Buy the report</button>

<script>
  // For the interface only. Deliver when your server gets the signed webhook.
  document.addEventListener("pq402:success", (event) => {
    event.target.textContent = "Paid. Thank you.";
  });
</script>`;

export const sellReact = `"use client";
import { Pq402CheckoutButton } from "@pq402xyz/sdk/react";

export function BuyButton({ linkId }: { linkId: string }) {
  return (
    <Pq402CheckoutButton
      linkId={linkId}
      // For the interface only. Deliver when your server gets the signed webhook.
      onSuccess={(receipt) => console.log("Paid", receipt.id)}
    >
      Buy the report
    </Pq402CheckoutButton>
  );
}`;

export const sellCredits = `import {
  applySessionVoucher, newSessionLedger, sessionIdOf, verifySessionVoucher,
  type CheckoutEvent, type SessionLedger, type SignedSessionOpen, type SignedSessionVoucher,
} from "@pq402xyz/sdk";

// In production, your database.
const credits = new Map<string, { open: SignedSessionOpen; ledger: SessionLedger }>();

/** Call it from your webhook, once the signature and the checkout ID are checked. */
export function addCredit({ credit }: Extract<CheckoutEvent, { type: "payment.settled" }>["data"]) {
  if (!credit) return;
  const id = sessionIdOf(credit.fields);
  const { cap, expiresAt } = credit.fields;
  // The same event can arrive again. It must not refill the credit.
  if (!credits.has(id)) credits.set(id, { open: credit, ledger: newSessionLedger(cap, expiresAt) });
}

/** Charges one call. The buyer's session key signed the voucher for this input and price. */
export function charge(voucher: SignedSessionVoucher, input: unknown, lamports: bigint) {
  const credit = credits.get(voucher?.fields?.sessionId);
  if (!credit) return { ok: false, error: "unknown_credit" };
  const { network, facilitator, sessionPublicKey } = credit.open.fields;
  const checked = verifySessionVoucher(voucher, {
    network, facilitator, publicKey: sessionPublicKey,
    sessionId: sessionIdOf(credit.open.fields), endpoint: "search", input,
  });
  if (!checked.valid) return { ok: false, error: checked.reason };

  const decision = applySessionVoucher(credit.ledger, voucher.fields, lamports);
  if (decision.outcome === "refuse") return { ok: false, error: decision.code };
  // With a database, write it only if the old ledger is still the stored one.
  if (decision.outcome === "accept") credit.ledger = decision.ledger;
  return { ok: true, spent: credit.ledger.spent };
}`;

export const buyCheckout = `import { payCheckout, verifyCheckoutReceipt } from "@pq402xyz/sdk";

// On the test network this makes a temporary wallet with test SOL. On Mainnet, pass your wallet and a limit.
const paid = await payCheckout("https://pq402.com/pay/pl_YOUR_LINK_ID");

console.log(paid.order.title, paid.receipt.fields.transaction);
console.log(verifyCheckoutReceipt(paid)); // Signed by pq402.com, for exactly this order.`;
