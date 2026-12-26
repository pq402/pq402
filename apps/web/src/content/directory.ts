import type { PaidEndpoint } from '@/lib/paid-endpoints';
import { site } from '@/config/site';

/** Public addresses, the same ones that /check offers. The first is the sample wallet in Solana's own docs. */
export const EXAMPLE_ADDRESS = 'vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg';

export const intro = 'Three working APIs that charge for each call. No account and no API key: each call costs a little test SOL, and a failed lookup isn’t charged.';

export const notes: { title: string; body: string }[] = [
  { title: 'Paying', body: 'The first request gets HTTP 402 and a price. This page makes a wallet, funds it with test SOL, signs a TransactionV2 with ML-DSA-44 and sends your request again with the payment inside. The key never leaves this tab, and the wallet is gone when you close it.' },
  { title: 'When you’re charged', body: 'Your input and your payment are checked first. Then the API does the work, and only then does the payment settle. If Mainnet can’t be read or the input is wrong, nothing settles.' },
  { title: 'What’s real', body: 'Payments settle on Solana Edgenet, a test network whose SOL has no value. Mainnet is only ever read. Each answer has a receipt signed with ML-DSA-65, which you can check for yourself.' },
];

export const encryption = {
  label: 'Encrypt response with ML-KEM-768 (FIPS 203)',
  about: 'This page makes a new key pair for each call and sends the public key with the payment. The answer comes back encrypted, and is decrypted in this tab.',
  limits: [
    'It protects the answer from anyone who records the traffic, including someone who has a quantum computer in the future.',
    'Your request and its input don’t get this protection. Only TLS covers them.',
    'pq402.com makes the answer, so it sees it.',
    'The envelope alone doesn’t prove who encrypted it.',
  ],
};

/** What each API looks at. */
export const reads: Record<PaidEndpoint['id'], string> = {
  'quantum-audit': 'Mainnet. Read-only · No signature',
  'txv2-inspect': 'Your transaction, or one from Edgenet',
  'solana-snapshot': 'Mainnet and Edgenet. Read-only · No signature',
};

/** The input each code sample starts with. An optional one is left out, so the sample stays short enough to read. */
export const sampleInput = ({ input }: PaidEndpoint, value?: string): Record<string, string> => (input?.required ? { [input.field]: value || EXAMPLE_ADDRESS } : {});

const hint = ({ input }: PaidEndpoint) => (input && !input.required ? `\n// To inspect your own: { ${input.field}: "base64 or hex" }` : '');
const literal = (input: Record<string, string>) => `{${Object.entries(input).map(([key, value]) => ` ${key}: ${JSON.stringify(value)} `).join(',')}}`;

export const curlFor = (endpoint: PaidEndpoint, input: Record<string, string>) => `# Shows the price: HTTP 402 and the payment terms.
# curl can't sign a payment, so use the SDK code to get the answer.
curl -i -X ${endpoint.method} ${site.url}${endpoint.path} \\
  -H 'content-type: application/json' \\
  -d '${JSON.stringify(input)}'`;

const show = 'console.log(response.status, await response.json());';
const decryptAndShow = `const answer = await response.json();
if (!response.ok) throw new Error(\`HTTP \${response.status}: \${answer.error}\`);

// The envelope is bound to this receipt, so check the receipt first.
const { receipt, encrypted } = answer;
if (!verifyDeliveryReceipt(receipt).valid) throw new Error("The receipt is not valid");
const result = await decryptPaidResponse({ secretKey: kem.secretKey, receiptId: receipt.hash, envelope: encrypted });
console.log(JSON.parse(bytesToUtf8(result)));`;

export const sdkFor = (endpoint: PaidEndpoint, input: Record<string, string>, encrypt = false) => `// npm install @pq402xyz/sdk, then save this as pay.mjs and run: node pay.mjs
import {
  agentFromKeypair, assertWithinLimit, base58Encode, createPaymentPayload,
  deriveMlDsa44Keypair, randomWalletSeed, selectRequirement,${encrypt ? '\n  bytesToBase64, bytesToUtf8, decryptPaidResponse, generateKemKeypair,\n  HEADER_PQ402_KEM_PUBLIC_KEY, verifyDeliveryReceipt,' : ''}
} from "@pq402xyz/sdk";

const api = "${site.url}/api/v1";
const url = "${site.url}${endpoint.path}";
const input = ${literal(input)};${hint(endpoint)}

const post = (to, body${encrypt ? ', headers' : ''}) => fetch(to, {
  method: "POST",
  headers: { "content-type": "application/json"${encrypt ? ', ...headers' : ''} },
  body: JSON.stringify(body),
});

// A new wallet, funded with Edgenet test SOL.
const agent = agentFromKeypair(deriveMlDsa44Keypair(randomWalletSeed()));
const funded = await post(\`\${api}/demo/faucet\`, { address: base58Encode(agent.address) });
if (!funded.ok) throw new Error(\`The faucet answered HTTP \${funded.status}\`);

// The first answer is HTTP 402 with the price. Refuse more than 0.01 SOL.
const priced = await post(url, input);
if (priced.status !== 402) throw new Error(\`Expected HTTP 402, got \${priced.status}\`);
const required = await priced.json();
const requirements = selectRequirement(required);
assertWithinLimit(requirements);

${encrypt ? `// An ML-KEM-768 key pair for this one answer. The secret key stays here.
const kem = generateKemKeypair();
const headers = { [HEADER_PQ402_KEM_PUBLIC_KEY]: bytesToBase64(kem.publicKey) };

` : ''}// Sign, then send the payment and the input together.
const paymentPayload = await createPaymentPayload({ required, requirements, keys: { agent } });
const response = await post(url, { paymentPayload, ...input }${encrypt ? ', headers' : ''});
${encrypt ? decryptAndShow : show}`;
