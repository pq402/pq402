import type { PaidEndpoint } from '@/lib/paid-endpoints';
import { site } from '@/config/site';

/** Public addresses, the same ones that /check offers. The first is the sample wallet in Solana's own docs. */
export const EXAMPLE_ADDRESS = 'vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg';

export const intro = {
  up: 'Call three APIs that charge by the request, with no account or API key. Pay with test SOL over HTTP 402 and get each answer with a signed receipt. Failed lookups aren’t charged.',
  ended: 'Three APIs that charge by the request over HTTP 402, with no account or API key. They took test SOL, so new calls stopped when Solana’s test network ended.',
};

export const notes: { title: string; body: string }[] = [
  { title: 'How a call is paid', body: 'The first request returns HTTP 402 with the price. This page creates a wallet, funds it with test SOL, signs a TransactionV2 with ML-DSA-44 and sends the request again with the payment attached. The key stays in this tab and is erased when you close it.' },
  { title: 'When a call is charged', body: 'The API validates your input and payment, does the work and then settles. If the input is wrong or Mainnet can’t be read, the payment isn’t settled.' },
  { title: 'Networks and receipts', body: 'Payments use test SOL, which has no value, on Solana’s temporary test network. Mainnet data is read-only. Every paid answer includes a receipt signed with ML-DSA-65 that anyone can verify offline, also after the network ends.' },
];

export const encryption = {
  label: 'Encrypt the answer with ML-KEM-768 (FIPS 203)',
  about: 'Each call uses a new key pair and sends the public key with the payment. The answer arrives encrypted and is decrypted in this tab.',
  limits: [
    'Protects the answer from anyone who records the traffic today to decrypt it later with a quantum computer.',
    'Covers the answer. Your request and its input are protected by TLS.',
    'PQ402 produces the answer and can read it.',
    'The envelope doesn’t identify who encrypted it.',
  ],
};

/** What each API looks at. */
export const reads: Record<PaidEndpoint['id'], string> = {
  'quantum-audit': 'Mainnet. Read-only · No signature',
  'txv2-inspect': 'Your transaction, or one from the test network',
  'solana-snapshot': 'Mainnet and the test network. Read-only · No signature',
};

/** The input each code sample starts with. An optional one is left out, so the sample stays short enough to read. */
export const sampleInput = ({ input }: PaidEndpoint, value?: string): Record<string, string> => (input?.required ? { [input.field]: value || EXAMPLE_ADDRESS } : {});

const hint = ({ input }: PaidEndpoint) => (input && !input.required ? `\n// To inspect your own: { ${input.field}: "base64 or hex" }` : '');
const literal = (input: Record<string, string>) => `{${Object.entries(input).map(([key, value]) => ` ${key}: ${JSON.stringify(value)} `).join(',')}}`;

export const curlFor = (endpoint: PaidEndpoint, input: Record<string, string>) => `# Returns the price: HTTP 402 and the payment terms.
# To pay and get the answer, use the SDK snippet.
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

// A new wallet, funded with test SOL.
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
