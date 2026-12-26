/** Code shown on /docs. test/snippets.test.ts type-checks every TypeScript snippet against the SDK. */
export const install = 'npm install @pq402xyz/sdk';
export const installSource = `git clone https://github.com/pq402/pq402
cd pq402
pnpm install
pnpm --filter @pq402xyz/sdk build

# then, from your own project
npm install /path/to/pq402/packages/sdk`;

export const pay = `import {
  agentFromKeypair, base58Encode, createPq402Client,
  deriveMlDsa44Keypair, PQ402_API_BASE, randomWalletSeed,
} from "@pq402xyz/sdk";

// A new wallet. Save the seed if you want to use it again.
const agent = agentFromKeypair(deriveMlDsa44Keypair(randomWalletSeed()));

// Fund it with Edgenet test SOL.
await fetch(\`\${PQ402_API_BASE}/demo/faucet\`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ address: base58Encode(agent.address) }),
});

// Works like fetch. A 402 is paid and the request is retried.
const client = createPq402Client({ keys: { agent } });
const response = await client.fetch(\`\${PQ402_API_BASE}/demo/protected\`);
console.log(response.status, await response.json());`;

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

export const agentTool = `import {
  agentFromKeypair, createPq402Client, deriveMlDsa44Keypair, hexToBytes, PaymentLimitError,
} from "@pq402xyz/sdk";

const seed = hexToBytes(process.env.AGENT_SEED!);
const agent = agentFromKeypair(deriveMlDsa44Keypair(seed));
// A higher price throws before anything is signed.
const client = createPq402Client({ keys: { agent }, maxLamports: 10_000n });

const ALLOWED_HOSTS = new Set(["pq402.com"]);

// Give this definition to your model as a tool.
export const paidFetchTool = {
  name: "paid_fetch",
  description:
    "Fetch a URL that may cost money. Pays HTTP 402 requests in Edgenet test SOL.",
  input_schema: {
    type: "object",
    properties: { url: { type: "string", description: "Full https URL" } },
    required: ["url"],
  },
} as const;

// Run this when the model calls the tool. The limits live here, not in the prompt.
export async function paidFetch({ url }: { url: string }) {
  const target = new URL(url);
  if (target.protocol !== "https:" || !ALLOWED_HOSTS.has(target.hostname)) {
    return { error: "host_not_allowed" };
  }

  try {
    const response = await client.fetch(target, { redirect: "error" });
    return {
      status: response.status,
      transaction: response.headers.get("X-PQ402-TRANSACTION"),
      body: await response.text(),
    };
  } catch (error) {
    if (error instanceof PaymentLimitError) {
      return { error: "over_budget", price: error.amount.toString() };
    }
    throw error;
  }
}`;

export const agentPrompt = `You can pay for web requests with the paid_fetch tool.

- Use it only when a URL answers HTTP 402 or the user asks for a paid resource.
- Payments use Solana Edgenet test SOL and cannot be undone.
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
import { createQavviBridgeGuard } from "@pq402xyz/sdk/qavvi";

// Your options hold your wallet, authorization key, RPC server and limits.
export const payReviewed = (url: string, options: BridgePaymentOptions) =>
  bridgeFetch(url, undefined, {
    ...options,
    // The wallet signs only if Qavvi's review of the same terms passes.
    beforeSign: createQavviBridgeGuard(),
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
export const devPaywall = `import { withPq402Paywall } from "@pq402xyz/sdk";

export const report = withPq402Paywall(
  () => Response.json({ report: "Paid content" }),
  {
    priceLamports: 1_000_000,
    payTo: "YOUR_PQ402_ADDRESS",
    // Simulated money, so only for development.
    networks: ["local-sim"],
    facilitatorUrl: "http://localhost:4020/api/v1",
  },
);`;
