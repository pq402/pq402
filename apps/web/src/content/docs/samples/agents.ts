/** Code on the agents, sessions, encryption, local and receipts pages. Each TypeScript sample is a complete module. */

/** The agent's wallet, on the test network. */
export const agentFund = `curl https://pq402.com/api/v1/demo/faucet \\
  -H 'content-type: application/json' \\
  -d '{"address":"YOUR_AGENT_ADDRESS"}'`;
export const agentSeed = `export AGENT_SEED="$(node -p 'require("./pq402-key.json").seed')"`;

export const agentFetch = `import { agentFromKeypair, deriveMlDsa44Keypair, hexToBytes } from "@pq402xyz/sdk";
import { createPq402Fetch, Pq402AgentError } from "@pq402xyz/sdk/agents";

const paidFetch = createPq402Fetch({
  signer: agentFromKeypair(deriveMlDsa44Keypair(hexToBytes(process.env.AGENT_SEED!))),
  allowedOrigins: ["https://pq402.com"],
  maxPerCall: 2_000_000n,
  budget: 20_000_000n, // in total, until this process restarts
  onPayment: ({ transaction, amount, paid }) => console.log(transaction, amount, paid),
});

try {
  const response = await paidFetch("https://pq402.com/api/v1/demo/protected");
  console.log(response.status, await response.json(), paidFetch.budget());
} catch (error) {
  if (!(error instanceof Pq402AgentError)) throw error;
  // "no", "yes" or "unknown". Pay again only after "no".
  console.log(error.code, error.paid, error.payment?.transaction);
}`;

export const agentExact = `import { MainnetRpc, type MainnetWallet, type MlDsaKeypair } from "@pq402xyz/sdk";
import { createPq402Fetch } from "@pq402xyz/sdk/agents";

export const agentFetch = (wallet: MainnetWallet, authorizationKey: MlDsaKeypair) =>
  createPq402Fetch({
    allowedOrigins: ["https://api.example.com"],
    maxPerCall: 0n, // no test SOL
    budget: 0n,
    mainnet: {
      wallet, // real money
      authorizationKey, // signs only payments to PQ402 sellers
      rpc: new MainnetRpc({ url: process.env.MAINNET_RPC_URL! }),
      maxPerCall: { usdc: 20_000n }, // 0.02 USDC
      budget: { usdc: 1_000_000n }, // 1 USDC
      standardExact: true,
    },
    onPayment: ({ paid, amount, transaction }) => console.log(paid, amount, transaction),
  });`;

export const buyExact = `import { mainnetWalletFromSecretKey } from "@pq402xyz/sdk";
import { exactFetch, ExactPaymentError, NETWORK_SOLANA_MAINNET, sendExactPayment } from "@pq402xyz/sdk/x402";

export async function buy(url: string, secretKey: Uint8Array) {
  const rpc = process.env.MAINNET_RPC_URL!;
  const { response, paid, transaction } = await exactFetch(url, undefined, {
    wallet: mainnetWalletFromSecretKey(secretKey), // real money
    network: NETWORK_SOLANA_MAINNET,
    rpc,
    maxAmount: 20_000n, // 0.02 USDC
  }).catch((error: unknown) => {
    if (!(error instanceof ExactPaymentError)) throw error; // nothing was sent
    // It was sent, but no answer came. The same payment can't be made twice, a new one can.
    return sendExactPayment(error.payment, {}, { rpc });
  });
  // It may have been paid. Look at the wallet's latest transactions before you pay again.
  if (paid === "unknown") console.warn(\`Unknown outcome: \${transaction || "no transaction named"}\`);
  if (!response.ok) throw new Error(\`The seller answered \${response.status}, paid: \${paid}, transaction: \${transaction || "not named"}\`);
  return response;
}`;

export const agentAnthropic = `import { createPq402Tool } from "@pq402xyz/sdk/agents";

export const tool = createPq402Tool({
  allowedOrigins: ["https://pq402.com"],
  maxPerCall: 2_000_000n,
  budget: 20_000_000n, // in total, until this process restarts
});
// In your request: tools: [tool.anthropic]

type Content = { type: string; id?: string; name?: string; input?: unknown };

/** Takes the content of the model's message. Send the result back as the next user message. */
export async function runTools(content: Content[]) {
  const results = [];
  for (const block of content) {
    if (block.type !== "tool_use" || block.name !== tool.name) continue;
    const result = await tool.execute(block.input);
    results.push({
      type: "tool_result",
      tool_use_id: block.id,
      content: JSON.stringify(result),
      is_error: result.error !== null,
    });
  }
  return results;
}`;

export const agentOpenai = `import { createPq402Tool } from "@pq402xyz/sdk/agents";

export const tool = createPq402Tool({
  allowedOrigins: ["https://pq402.com"],
  maxPerCall: 2_000_000n,
  budget: 20_000_000n, // in total, until this process restarts
});
// In your request: tools: [tool.openai]

type Item = { type: string; call_id?: string; name?: string; arguments?: string };

/** Takes the output of a response. Add the result to the input of the next request. */
export async function runTools(output: Item[]) {
  const results = [];
  for (const item of output) {
    if (item.type !== "function_call" || item.name !== tool.name) continue;
    results.push({
      type: "function_call_output",
      call_id: item.call_id,
      output: JSON.stringify(await tool.execute(item.arguments)),
    });
  }
  return results;
}`;

export const agentOpenaiChat = `import { createPq402Tool } from "@pq402xyz/sdk/agents";

export const tool = createPq402Tool({
  allowedOrigins: ["https://pq402.com"],
  maxPerCall: 2_000_000n,
  budget: 20_000_000n, // in total, until this process restarts
});
// In your request: tools: [tool.openaiChat]

type ToolCall = { id: string; type: string; function?: { name: string; arguments: string } };

/** Takes message.tool_calls. Add the result to the messages of the next request. */
export async function runTools(calls: ToolCall[]) {
  const results = [];
  for (const call of calls) {
    if (call.function?.name !== tool.name) continue;
    results.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify(await tool.execute(call.function.arguments)),
    });
  }
  return results;
}`;

/** A spending policy in the agent's own program. */
export const agentPolicy = `import { createPq402Tool, createSpendingPolicy } from "@pq402xyz/sdk/agents";

export const policy = createSpendingPolicy({
  test: {
    perDay: { lamports: 10_000_000n }, // in any 24 hours, to everyone together
    perSellerPerDay: { lamports: 5_000_000n },
  },
  expiresAt: "2027-12-31T00:00:00Z", // no payment from this time on
  freezeAfter: 3, // blocked payments in a row
});

export const tool = createPq402Tool({
  allowedOrigins: ["https://pq402.com"],
  maxPerCall: 2_000_000n, // lamports of test SOL
  budget: 1_000_000_000n, // in total until a restart, not per day
  policy,
});`;

export const agentPolicyControl = `await policy.stop(); // blocks every payment that hasn't left yet
console.log(await policy.status()); // the state, and what is used and left
await policy.resume(); // ends a stop or a freeze`;

export const agentPolicyStore = `import { readFile, rename, writeFile } from "node:fs/promises";
import type { PolicyStore } from "@pq402xyz/sdk/agents";

/** Keeps a policy in a file: always the same absolute path, used by one process at a time, where the model can't write. */
export function fileStore(path: string): PolicyStore {
  return {
    async read() {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; // the first start
        throw error;
      }
    },
    async write(state) {
      await writeFile(\`\${path}.new\`, state, { mode: 0o600 });
      await rename(\`\${path}.new\`, path);
    },
  };
}`;

export const policySign = `import {
  base58Encode, base64ToBytes, blake3Hash, bytesToBase64, bytesToHex, canonicalJson, concatBytes,
  deriveMlDsa65Keypair, findTypedSignerAddress, hexToBytes, randomBytes, signMlDsa65, utf8ToBytes,
} from "@pq402xyz/sdk";

/** Run this where the owner's key is. The agent sends only its public key, in base64. */
export function signLimits(agentPublicKey: string) {
  const owner = deriveMlDsa65Keypair(hexToBytes(process.env.OWNER_SEED!));
  const now = Date.now();
  const fields = {
    type: "PQ402 Delegation Certificate",
    version: 1,
    network: "solana-edgenet-pq",
    ownerPublicKey: bytesToBase64(owner.publicKey),
    agentPublicKey,
    agentAddress: base58Encode(findTypedSignerAddress(base64ToBytes(agentPublicKey)).address),
    maxPerRequest: "2000000", // 0.002 test SOL
    sessionCap: "10000000", // 0.01 test SOL in total
    scope: ["edgenet/blockhash", "edgenet/epoch"], // in alphabetical order
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
    nonce: bytesToHex(randomBytes(16)),
  };
  const bytes = concatBytes(
    utf8ToBytes("pq402-agent-delegation-v1"), Uint8Array.of(0), utf8ToBytes(canonicalJson(fields)),
  );
  const signature = signMlDsa65(bytes, owner.secretKey, { context: utf8ToBytes("pq402-agent-delegation") });
  return { fields, signature: bytesToBase64(signature), id: bytesToHex(blake3Hash(bytes)) };
}`;

export const policyPay = `import {
  agentFromKeypair, base64ToBytes, computeTransactionId, createPaymentPayload, deriveMlDsa44Keypair,
  hexToBytes, NETWORK_EDGENET_PQ, PQ402_API_BASE, readTerms,
} from "@pq402xyz/sdk";

const agent = agentFromKeypair(deriveMlDsa44Keypair(hexToBytes(process.env.AGENT_SEED!)));

const send = (body: object) =>
  fetch(\`\${PQ402_API_BASE}/agent-policy/execute\`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** certificate is what the owner signed. */
export async function buyEpoch(certificate: object) {
  const order = { endpoint: "edgenet/epoch", amount: "1000000" };

  // Without a payment, the answer is 402 with the terms.
  const required = await readTerms(await send(order));
  const requirements = required.accepts.find((item) => item.network === NETWORK_EDGENET_PQ);
  if (requirements?.amount !== order.amount) throw new Error("The terms don't match the order");

  const paymentPayload = await createPaymentPayload({ required, requirements, keys: { agent } });
  const { transaction } = paymentPayload.payload as { transaction: string };
  const id = computeTransactionId(base64ToBytes(transaction));

  // From here on, the payment may go through even if its answer is lost.
  const response = await send({ ...order, certificate, paymentPayload }).catch(() => null);
  const answer = await response?.json().catch(() => null);
  if (response?.ok && answer) return answer; // data, receipt, checks, and session with what is left
  // 403: a limit refused it, and the facilitator didn't co-sign.
  const refused = response?.status === 403 && answer && answer.error !== "payment_already_used";
  if (refused || answer?.reservationHeld === false) {
    throw new Error(\`Not paid. \${answer.error}: \${answer.message ?? "it wasn't settled"}\`);
  }
  throw new Error(\`Outcome unknown. Don't pay again. Look up transaction \${id}\`);
}`;

export const sessionEncrypted = `import { createSessionClient, type TxV2Signer } from "@pq402xyz/sdk";

export async function addressOf(wallet: TxV2Signer, publicKey: string) {
  const session = createSessionClient({ wallet });
  await session.open({ cap: 1_000_000n });
  try {
    // A new ML-KEM-768 key for this call. The voucher covers it, and the answer is decrypted here.
    const { result } = await session.call("mldsa44/address", { publicKey }, { encrypt: true });
    return result.address;
  } finally {
    await session.close();
  }
}`;

export const creditSpend = `import {
  payCheckout, sessionIdOf, sessionRequestHash, signSessionVoucher,
} from "@pq402xyz/sdk";

const { credit } = await payCheckout("https://pq402.com/pay/pl_YOUR_LINK_ID");
if (!credit) throw new Error("This checkout doesn't sell credit");
const { open, key } = credit; // Save both. Without the key, the credit can't be spent.

let nonce = 0;
let spent = 0n;

/** Call it one request at a time: each voucher builds on the one before. */
export async function search(input: object, price: bigint) {
  const voucher = signSessionVoucher({
    network: open.fields.network,
    sessionId: sessionIdOf(open.fields),
    facilitator: open.fields.facilitator,
    nonce: nonce + 1,
    amount: String(spent + price), // everything spent so far, this call included
    endpoint: "search",
    requestHash: sessionRequestHash("search", input),
  }, key);
  const response = await fetch("https://api.example.com/search", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ input, voucher }),
  });
  if (!response.ok) throw new Error(\`HTTP \${response.status}\`);
  nonce += 1;
  spent += price;
  return response.json();
}`;

export const encryptSell = `// app/api/report/route.ts
import {
  decodeKemPublicKey, encryptPaidResponse, HEADER_PQ402_KEM_PUBLIC_KEY, PQ402_API_BASE,
} from "@pq402xyz/sdk";
import { withPaywall, type RouteContext } from "@pq402xyz/sdk/next";

const paid = withPaywall({
  priceLamports: 1_000_000,
  payTo: "YOUR_SOLANA_ADDRESS",
  facilitatorUrl: PQ402_API_BASE,
}, async (request, { payment }) => {
  const { receipt } = payment;
  const result = { report: "paid content" };
  const key = request.headers.get(HEADER_PQ402_KEM_PUBLIC_KEY);
  if (!key || !receipt) return Response.json({ result, receipt });
  const encrypted = await encryptPaidResponse({
    publicKey: decodeKemPublicKey(key),
    receiptId: receipt.hash,
    body: JSON.stringify(result),
  });
  return Response.json({ encrypted, receipt });
});

/** Refuses a malformed key before the payment is taken. */
async function handler(request: Request, context: RouteContext) {
  const key = request.headers.get(HEADER_PQ402_KEM_PUBLIC_KEY);
  try {
    if (key !== null) decodeKemPublicKey(key);
  } catch {
    return Response.json({ error: "invalid_kem_public_key" }, { status: 400 });
  }
  return paid(request, context);
}

export const GET = handler;
export const POST = handler;`;

export const localTest = `import {
  agentFromKeypair, base58Encode, createPq402Client, deriveMlDsa44Keypair,
  HEADER_PQ402_RECEIPT, randomWalletSeed, verifyReceipt,
} from "@pq402xyz/sdk";

const simulator = "http://localhost:4020";
const agent = agentFromKeypair(deriveMlDsa44Keypair(randomWalletSeed()));

// Simulated SOL.
await fetch(\`\${simulator}/api/v1/demo/faucet\`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ address: base58Encode(agent.address) }),
});

const client = createPq402Client({ keys: { agent } });
const response = await client.fetch(\`\${simulator}/protected\`);

// The simulator makes a new receipt key each time it starts.
const status = await (await fetch(\`\${simulator}/api/v1/status\`)).json();
const checked = verifyReceipt(response.headers.get(HEADER_PQ402_RECEIPT), {
  trustedKeys: status.receiptPublicKey,
  network: "local-sim",
  minAmount: 1_000,
});
if (response.status !== 200 || !checked.valid) throw new Error("The payment failed");`;

export const receiptCheck = `import { verifyReceipt } from "@pq402xyz/sdk";

/** Takes an object, JSON or the X-PQ402-RECEIPT header. Makes no network request. */
export function readPayment(untrusted: unknown) {
  const checked = verifyReceipt(untrusted, {
    network: "solana-edgenet-pq",
    asset: "SOL",
    minAmount: 1_000,
    resource: "https://pq402.com/api/v1/demo/protected",
    // This is only for the demo. For your own sales, payTo is needed too: see "Require what was paid".
  });
  if (!checked.valid) throw new Error(checked.reason);
  return checked.receipt.fields; // Use this copy, not the input.
}`;

export const receiptSale = `import { verifyReceipt } from "@pq402xyz/sdk";

/** Refuses every receipt until payTo is your own address. */
export function readSale(untrusted: unknown) {
  const checked = verifyReceipt(untrusted, {
    network: "solana-edgenet-pq",
    asset: "SOL",
    payTo: "YOUR_SOLANA_ADDRESS",
    minAmount: 1_000_000, // Your price.
    resource: "https://shop.example/api/report", // Your URL.
  });
  if (!checked.valid) throw new Error(checked.reason);
  return checked.receipt.fields; // Use this copy, not the input.
}`;

export const receiptCli = `# Pay for the demo and save its receipt
npx @pq402xyz/sdk pay https://pq402.com/api/v1/demo/protected --receipt receipt.json

# Check it offline
npx @pq402xyz/sdk verify receipt.json

# Also check what was paid, and for what
npx @pq402xyz/sdk verify receipt.json --min-amount 1000 --asset SOL \\
  --resource https://pq402.com/api/v1/demo/protected`;

export const receiptCargo = `[dependencies]
pq402-wire = "0.12.0"
base64 = "0.22"
hex = "0.4"
serde_json = "1"`;

export const receiptRust = `use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::Value;

/// \`pinned_key\` is the facilitator's 1,952-byte receipt key, from your own settings.
pub fn is_genuine(json: &str, pinned_key: &[u8]) -> Result<bool, Box<dyn std::error::Error>> {
    let receipt: Value = serde_json::from_str(json)?;

    // The signed bytes: a domain, a zero byte, and the fields with sorted keys and no spaces.
    let mut signed = b"pq402-delivery-receipt-v1\\0".to_vec();
    signed.extend(serde_json::to_vec(&receipt["fields"])?);

    let hash = hex::decode(receipt["hash"].as_str().ok_or("no hash")?)?;
    let hash: [u8; 32] = hash.try_into().map_err(|_| "the hash is not 32 bytes")?;
    let signature = STANDARD.decode(receipt["signature"].as_str().ok_or("no signature")?)?;

    Ok(pq402_wire::verify_receipt(&signed, &hash, pinned_key, &signature))
}`;

export const receiptJson = `{
  "fields": {
    "mode": "solana-edgenet-pq",
    "network": "solana-edgenet-pq",
    "transaction": "<transaction ID>",
    "payer": "<payer address>",
    "payTo": "<seller address>",
    "amount": "1000",
    "asset": "SOL",
    "resource": "https://pq402.com/api/v1/demo/protected",
    "settledAt": "2026-12-23T21:40:00.000Z"
  },
  "signature": "<base64, 3,309 bytes>",
  "publicKey": "<base64, 1,952 bytes>",
  "hash": "<64 hex characters>"
}`;

export const envelopeJson = `{
  "v": "pq402-kem1",
  "receiptId": "<the receipt's hash, 64 hex characters>",
  "kemCiphertext": "<base64, 1,088 bytes>",
  "iv": "<base64, 12 random bytes>",
  "ciphertext": "<base64, AES-256-GCM output with its 16-byte tag at the end>"
}`;

export const mcpSettings = `{
  "mcpServers": {
    "pq402": {
      "command": "npx",
      "args": ["-y", "@pq402xyz/mcp"],
      "env": {
        "PQ402_MAX_LAMPORTS": "1000000"
      }
    }
  }
}`;

export const mcpSpendingRules = `{
  "mcpServers": {
    "pq402": {
      "command": "npx",
      "args": ["-y", "@pq402xyz/mcp"],
      "env": {
        "PQ402_MAX_LAMPORTS_PER_DAY": "10000000",
        "PQ402_MAX_LAMPORTS_PER_SELLER_PER_DAY": "5000000",
        "PQ402_FREEZE_AFTER": "3"
      }
    }
  }
}`;

export const mcpStop = `npx -y @pq402xyz/mcp stop
npx -y @pq402xyz/mcp resume`;

export const mcpGuard = `{
  "mcpServers": {
    "pq402": {
      "command": "npx",
      "args": ["-y", "-p", "@pq402xyz/mcp", "-p", "@qavvi/capsules@0.37.0", "pq402-mcp", "--qavvi-guard"],
      "env": { "PQ402_QAVVI_MAX_LAMPORTS": "1000000" }
    }
  }
}`;
