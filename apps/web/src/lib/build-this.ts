import { site } from '@/config/site';
import { EXAMPLE_ADDRESS } from '@/content/directory';
import { docHref } from '@/content/docs/nav';
import { GITHUB } from '@/content/site-map';
import { MAINNET_TOOLS, TOOLS, type ChatCall, type MainnetAsset, type Payment, type PayNetwork } from './agent-chat-rules';
import { AGENT_POLICY_PATH, formatSol, RANGES, type Endpoint } from './agent-policy-rules';
import { formatDecimal } from './pay-client';
import { quantumAudit, solanaSnapshot } from './paid-endpoints';

/** The code and links that carry a purchase over to a developer's own project. test/build-this.test.ts checks every name, path and flag. */
export type Purchase = {
  label: string; endpoint: Endpoint; lamports: number; address: string | null;
  /** Real money: the URL that is paid, and the price in the asset's smallest unit. Null on the test network. */
  mainnet: { url: string; asset: MainnetAsset; amount: number } | null;
};
export type Bought = { call: Pick<ChatCall, 'name' | 'input'> } & Pick<Payment, 'lamports' | 'network' | 'asset' | 'amount'>;

/** The purchase that was made, or the snapshot when there is none. `network` and `offered`, the asset the next payment would use, count only without a payment. */
export function purchaseOf(payment?: Bought, network: PayNetwork = 'test', offered: MainnetAsset = 'SOL'): Purchase {
  const name = payment?.call.name ?? 'read_solana', tool = TOOLS[name];
  const address = tool.input === 'address' ? payment?.call.input.address?.trim() || EXAMPLE_ADDRESS : null;
  const purchase = { label: tool.label, endpoint: tool.endpoint, lamports: payment?.lamports ?? tool.lamports, address };
  if ((payment ? payment.network : network) !== 'mainnet') return { ...purchase, mainnet: null };
  const { path, price } = MAINNET_TOOLS[name], asset = payment?.asset ?? offered;
  const url = new URL(path, site.url);
  // The authorization and the receipt name the whole URL, so the address is part of it.
  if (address !== null) url.searchParams.set('address', address);
  return { ...purchase, mainnet: { url: url.href, asset, amount: payment?.amount ?? price[asset] } };
}
export const priceOf = ({ lamports, mainnet }: Purchase) =>
  !mainnet ? `${formatSol(lamports)} test SOL` : mainnet.asset === 'USDC' ? `${formatDecimal(String(mainnet.amount), 6, 2)} USDC` : `${formatDecimal(String(mainnet.amount), 9)} SOL`;

/** `BRIDGE_NOTICE` of the SDK, which this file doesn't load. A test compares them. */
export const MAINNET_NOTICE = 'Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.';

/**
 * A string literal for TypeScript and JSON. A visitor or a model may have written the text, so everything outside
 * printable ASCII is escaped too: characters that reverse or hide text can't change what the code seems to say.
 */
const quote = (text: string) => JSON.stringify(text).replace(/[^\x20-\x7e]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`);
/** One argument for a POSIX shell. Nothing is special between single quotes but the quote itself. */
const shell = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

const url = `${site.url}${AGENT_POLICY_PATH}`;
const sol = (lamports: number) => formatSol(lamports);

/** The shortest version that is still safe to run. */
export const sdkCode = (purchase: Purchase) => (purchase.mainnet ? mainnetShort(purchase, purchase.mainnet) : testShort(purchase));
/** On Mainnet, one that survives a crash or an unclear answer. On the test network, one with the owner-signed budget that this page uses. */
export const sdkFullCode = (purchase: Purchase) => (purchase.mainnet ? mainnetCode(purchase, purchase.mainnet) : testCode(purchase));

type Mainnet = NonNullable<Purchase['mainnet']>;
const limitLine = (purchase: Purchase, { asset, amount }: Mainnet) => `${asset === 'USDC' ? 'maxUsdc' : 'maxLamports'}: ${amount}n, // at most ${priceOf(purchase)}, plus network fees`;

/** `bridgeFetch` pays at most once. Running the file again would be a new payment, so everything unclear ends in an error that says so. */
const mainnetShort = (purchase: Purchase, mainnet: Mainnet) => `// npm install @pq402xyz/sdk
// Save as pay.mts, then run: npx tsx pay.mts
import {
  base58Decode, bridgeFetch, deriveMlDsa65Keypair, hexToBytes, mainnetWalletFromSecretKey,
} from "@pq402xyz/sdk";

// Real money. Mainnet transfers settle with Ed25519 today;
// ML-DSA-65 signs the payment authorization and archival receipt.
const { response, receipt, receiptProblem } = await bridgeFetch(${quote(mainnet.url)}, undefined, {
  wallet: mainnetWalletFromSecretKey(base58Decode(process.env.MAINNET_SECRET_KEY!)),
  authorizationKey: deriveMlDsa65Keypair(hexToBytes(process.env.BRIDGE_SEED!)),
  ${limitLine(purchase, mainnet)}
  onSigned: ({ transaction }) => console.log("Signed", transaction),
});
// After any error past "Signed", look that transaction up. Running this again is a new payment.
if (!response.ok || !receipt || receiptProblem) throw new Error(\`HTTP \${response.status}, payment not proven\`);

const { result } = await response.json();
console.log(result, "Paid in", receipt.fields.transaction);
`;

/** The paid API with the same data and price. The limit is in the code. */
function testShort({ lamports, address }: Purchase): string {
  const head = '// npm install @pq402xyz/sdk\n// Save as buy.mts, then run: npx tsx buy.mts\n';
  if (address === null) return `${head}import { preparePayment, sendPayment } from "@pq402xyz/sdk";

const url = "${site.url}${solanaSnapshot.path}";

// HTTP 402 with the price. A temporary wallet with free test SOL signs with ML-DSA-44.
const payment = await preparePayment(url, await fetch(url), { maxLamports: ${lamports}n });
console.log("Signed", payment.transaction);

// Sends the payment once and checks the ML-DSA-65 receipt.
const { response, receiptProblem } = await sendPayment(payment);
if (!response.ok || receiptProblem) throw new Error(\`HTTP \${response.status}, payment not proven\`);

console.log((await response.json()).result);
`;
  return `${head}import { preparePayment, verifyReceipt } from "@pq402xyz/sdk";

const url = "${site.url}${quantumAudit.path}";
const input = { address: ${quote(address)} };
const post = (body: object) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

// HTTP 402 with the price. A temporary wallet with free test SOL signs with ML-DSA-44.
const payment = await preparePayment(url, await post(input), { maxLamports: ${lamports}n });
console.log("Signed", payment.transaction);

const response = await post({ ...input, paymentPayload: payment.payload });
const answer = await response.json();
if (!response.ok) throw new Error(\`HTTP \${response.status}, payment not proven\`);

// Check the ML-DSA-65 receipt against PQ402's published key.
const { network, asset, payTo, amount } = payment.terms;
const checked = verifyReceipt(answer.receipt, { network, asset, payTo, amount, resource: payment.url });
if (!checked.valid || checked.receipt.fields.transaction !== payment.transaction) throw new Error("The receipt is not valid");

console.log(answer.result);
`;
}

/**
 * The signed payment is written to a file before it is sent, and the file goes away only once the result is certain.
 * So running the code again after a crash or an unclear answer sends that same payment, which can land only once.
 */
const mainnetCode = (purchase: Purchase, mainnet: Mainnet) => `// npm install @pq402xyz/sdk
// Save as pay.mts, then run: npx tsx pay.mts
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import {
  base58Decode, base64ToBytes, bridgeFetch, BridgePaymentError, bytesToBase64,
  deriveMlDsa65Keypair, hexToBytes, mainnetWalletFromSecretKey, sendPayment,
} from "@pq402xyz/sdk";

// Real money. Mainnet transfers settle with Ed25519 today;
// ML-DSA-65 signs the payment authorization and archival receipt.
const url = ${quote(mainnet.url)};

// The signed payment stays in this file until its result is certain. Keep it private.
const saved = "payment.json";

async function buy() {
  if (existsSync(saved)) {
    // Sends the same signed payment again. It can land only once.
    const payment = JSON.parse(readFileSync(saved, "utf8"));
    return sendPayment({ ...payment, receiptKey: base64ToBytes(payment.receiptKey) });
  }
  return bridgeFetch(url, undefined, {
    // The Ed25519 secret key of the wallet that pays, in base58.
    wallet: mainnetWalletFromSecretKey(base58Decode(process.env.MAINNET_SECRET_KEY!)),
    // The 32-byte seed of your ML-DSA-65 key, in hex. It can't move money.
    authorizationKey: deriveMlDsa65Keypair(hexToBytes(process.env.BRIDGE_SEED!)),
    ${limitLine(purchase, mainnet)}
    // Runs before anything is sent. If it throws, nothing is paid.
    onSigned: ({ signedTransaction: _, ...payment }) =>
      writeFileSync(
        saved,
        JSON.stringify({ ...payment, receiptKey: bytesToBase64(payment.receiptKey) }),
        { flag: "wx", mode: 0o600 },
      ),
  });
}

try {
  const { response, receipt, receiptProblem } = await buy();
  const answer = await response.json();
  if (response.ok && receipt && receiptProblem === null) {
    console.log(answer.result);
    console.log("Paid", receipt.fields.amount, "in", receipt.fields.transaction);
    rmSync(saved, { force: true });
  } else if (answer.charged === false) {
    console.error("Nothing was paid:", answer.message ?? answer.error);
    rmSync(saved, { force: true });
    process.exitCode = 1;
  } else {
    throw new Error(\`HTTP \${response.status}, and no receipt proves the payment. Look it up before you pay again\`);
  }
} catch (error) {
  // "no": nothing was paid, so you can start again.
  if (error instanceof BridgePaymentError && error.paid === "no") rmSync(saved, { force: true });
  // "unknown" or "yes": the file stays, and the next run sends the same payment, never a new one.
  if (error instanceof BridgePaymentError) console.error("Paid:", error.paid, error.payment.transaction);
  throw error;
}
`;

function testCode({ endpoint, lamports, address }: Purchase): string {
  const order = `{ endpoint: "${endpoint}", amount: "${lamports}"${address === null ? '' : `, input: { address: ${quote(address)} }`} }`;
  const cap = Math.max(RANGES.sessionCap.min, lamports);
  return `// npm install @pq402xyz/sdk
// Save as buy.mts, then run: npx tsx buy.mts
import {
  agentFromKeypair, base58Encode, blake3Hash, bytesToBase64, bytesToHex, canonicalJson,
  concatBytes, createPaymentPayload, generateMlDsa44Keypair, generateMlDsa65Keypair,
  NETWORK_EDGENET_PQ, PQ402_API_BASE, randomBytes, readTerms, signMlDsa65, utf8ToBytes,
  verifyReceipt,
} from "@pq402xyz/sdk";

const order = ${order};
const post = (path: string, body: object) =>
  fetch(\`\${PQ402_API_BASE}\${path}\`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

// Two new keys: the owner sets the budget, the agent pays from it.
const owner = generateMlDsa65Keypair();
const agent = agentFromKeypair(generateMlDsa44Keypair());
const agentAddress = base58Encode(agent.address);
const funded = await post("/demo/faucet", { address: agentAddress }); // test SOL
if (!funded.ok) throw new Error(\`The faucet answered HTTP \${funded.status}\`);

// 1. The owner signs the budget with ML-DSA-65.
const now = Date.now();
const fields = {
  type: "PQ402 Delegation Certificate",
  version: 1,
  network: NETWORK_EDGENET_PQ,
  ownerPublicKey: bytesToBase64(owner.publicKey),
  agentPublicKey: bytesToBase64(agent.publicKey),
  agentAddress,
  maxPerRequest: "${lamports}", // ${sol(lamports)} test SOL for one payment
  sessionCap: "${cap}", // ${sol(cap)} test SOL in total
  scope: [order.endpoint],
  issuedAt: new Date(now).toISOString(),
  expiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
  nonce: bytesToHex(randomBytes(16)),
};
const bytes = concatBytes(
  utf8ToBytes("pq402-agent-delegation-v1"), Uint8Array.of(0), utf8ToBytes(canonicalJson(fields)),
);
const context = utf8ToBytes("pq402-agent-delegation");
const certificate = {
  fields,
  signature: bytesToBase64(signMlDsa65(bytes, owner.secretKey, { context })),
  id: bytesToHex(blake3Hash(bytes)),
};

// 2. HTTP 402 with the price. The agent signs the payment with ML-DSA-44.
const required = await readTerms(await post("/agent-policy/execute", order));
const requirements = required.accepts.find((item) => item.network === NETWORK_EDGENET_PQ);
if (requirements?.amount !== order.amount) throw new Error("The price doesn't match the order");
const paymentPayload = await createPaymentPayload({ required, requirements, keys: { agent } });

// 3. PQ402 checks the budget, settles the payment and signs a receipt.
const response = await post("/agent-policy/execute", { ...order, certificate, paymentPayload });
const answer = await response.json();
// If the result is unknown, look the payment up before you pay again.
if (!response.ok) throw new Error(\`HTTP \${response.status}: \${answer.message ?? answer.error}\`);

// 4. Check the ML-DSA-65 receipt against PQ402's published key.
const { network, asset, payTo, amount } = requirements;
const checked = verifyReceipt(answer.receipt, {
  network, asset, payTo, amount, resource: required.resource.url,
});
if (!checked.valid) throw new Error(\`Receipt refused: \${checked.reason}\`);

console.log(answer.data);
console.log("Paid", amount, "lamports in", answer.transaction);
`;
}

/** The request the page sends before it pays. It has no payment, so the answer is 402 with the terms. */
export function curlCode({ endpoint, lamports, address, mainnet }: Purchase): string {
  if (mainnet) return `curl -i ${shell(mainnet.url)}`;
  const body = `{"endpoint":${quote(endpoint)},"amount":"${lamports}"${address === null ? '' : `,"input":{"address":${quote(address)}}`}}`;
  return `curl -i -X POST ${url} \\
  -H 'content-type: application/json' \\
  -d ${shell(body)}`;
}

export const MCP_PACKAGE = '@pq402xyz/mcp';
/** The price becomes the limit for one payment. A model can't raise it. The server never pays on Mainnet, so there it needs none. */
export const mcpConfig = ({ lamports, mainnet }: Purchase) =>
  JSON.stringify({ mcpServers: { pq402: { command: 'npx', args: ['-y', MCP_PACKAGE], ...(!mainnet && { env: { PQ402_MAX_LAMPORTS: String(lamports) } }) } } }, null, 2);
/** The server's payment tool sends GET without an input and only on the test network, so it can buy the snapshot there. For a wallet it has a lookup that costs nothing. */
export function mcpPrompt({ address, mainnet }: Purchase): string {
  if (mainnet && address === null) return 'Verify this PQ402 receipt, and show who was paid and how much: PASTE_RECEIPT_JSON';
  if (address === null) return `Pay for ${site.url}${solanaSnapshot.path} and verify the receipt.`;
  // The text goes to a model, so anything that isn't an address stays out of it.
  return `Check whether ${/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address) ? address : EXAMPLE_ADDRESS} exposes its public key.`;
}

export const SKILL_URL = `${site.url}/skill.md`;
/** The same command as in README.md and /docs/agent-skill. */
export const skillCode = `curl -fsSL --create-dirs -o ~/.claude/skills/pq402/SKILL.md ${SKILL_URL}`;

/** A file in the public repository, and the page of the documentation about it. */
export type Source = { file: string; docs: string };
export const sourceHref = (file: string) => `${GITHUB}/blob/main/${file}`;
export const docsHref = docHref;

type Step = Source & { title: string; detail: string };
const TEST_STEPS: readonly Step[] = [
  { title: 'Sign the budget', detail: 'Owner key, ML-DSA-65', file: 'apps/web/src/lib/agent-policy.ts', docs: 'agents#policy-sign' },
  { title: 'Sign the payment', detail: 'Agent key, ML-DSA-44', file: 'packages/sdk/src/client/payment.ts', docs: 'agents#policy-pay' },
  { title: 'Check the budget', detail: 'Before PQ402 co-signs', file: 'apps/web/src/lib/agent-policy-check.ts', docs: 'agents#policy-checks' },
  { title: 'Settle', detail: 'Solana test network', file: 'packages/sdk/src/facilitator/core.ts', docs: 'api/facilitator' },
  { title: 'Sign the receipt', detail: 'PQ402 key, ML-DSA-65', file: 'packages/sdk/src/bridge/receipt.ts', docs: 'receipts' },
];
/** The buyer's wallet signs the transfer, and PQ402 sends it and checks it once it is final. */
const MAINNET_STEPS: readonly Step[] = [
  { title: 'Sign the authorization', detail: 'Your key, ML-DSA-65', file: 'packages/sdk/src/bridge/authorization.ts', docs: 'bridge#pay' },
  { title: 'Sign the transfer', detail: 'Your wallet, Ed25519', file: 'packages/sdk/src/bridge/mainnet.ts', docs: 'bridge#how-it-settles' },
  { title: 'Verify the transfer', detail: 'Final on Solana Mainnet', file: 'packages/sdk/src/facilitator/core.ts', docs: 'bridge#how-it-settles' },
  { title: 'Sign the receipt', detail: 'PQ402 key, ML-DSA-65', file: 'packages/sdk/src/bridge/receipt.ts', docs: 'receipts#mainnet' },
];
export const STEPS: Record<PayNetwork, readonly Step[]> = { test: TEST_STEPS, mainnet: MAINNET_STEPS };
export const TAB_SOURCES = {
  sdk: { file: 'packages/sdk/src/client/pay.ts', docs: 'sdk#prepare-payment' },
  curl: { file: 'apps/web/src/app/api/v1/agent-policy/execute/route.ts', docs: 'api/paid' },
  mcp: { file: 'packages/mcp/README.md', docs: 'mcp#setup' },
  skill: { file: 'skills/pq402/SKILL.md', docs: 'agent-skill' },
} as const satisfies Record<string, Source>;
/** For the full example with a signed budget. */
export const BUDGET_SOURCE: Source = { file: 'packages/sdk/src/index.ts', docs: 'agents#policy' };
export const MAINNET_TAB_SOURCES = {
  ...TAB_SOURCES,
  sdk: { file: 'packages/sdk/src/client/bridge.ts', docs: 'bridge#recover' },
  curl: { file: 'apps/web/src/lib/agent-mainnet.ts', docs: 'bridge' },
  mcp: { file: 'packages/mcp/README.md', docs: 'mcp#tools' },
} as const satisfies Record<string, Source>;
