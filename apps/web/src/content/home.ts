import type { SocialIcon } from '@/components/social-icons';
import { CRATE, GITHUB, NPM, X } from './site-map';
import { install } from './snippets';

/**
 * Home page copy. Navigation and footer links live in site-map.ts.
 * Technical figures were checked on 2026-12-23 against SIMD-0759, SIMD-0742, SIMD discussion #763,
 * @x402/svm 2.35.0 and @noble/post-quantum 0.8.1. Sources: ../../CLAIMS.md
 */
const link = (label: string, href: string) => ({ label, href });

export const cta = link('Check wallet', '/check');

/** Icon links in the menu. The footer shows the same ones with their names. */
export const socials: { icon: SocialIcon; label: string; href: string }[] = [
  { icon: 'x', label: 'PQ402 on X', href: X }, { icon: 'github', label: 'PQ402 on GitHub', href: GITHUB },
  { icon: 'npm', label: 'npm', href: NPM }, { icon: 'crate', label: 'pq402-wire on crates.io', href: CRATE },
];

export const hero = {
  title: ['Quantum-safe', 'Solana transactions'],
  intro: 'Every ordinary Solana address is a public key, and a large enough quantum computer could turn it into the private key. PQ402 signs and settles with keys built to resist that. Live on Solana Edgenet today.',
  commands: [
    { label: 'Install the SDK', text: install },
    { label: 'Call the live API', text: 'curl https://pq402.com/api/v1/status' },
  ],
  links: [
    { ...link('Check your wallet’s exposure', '/check'), copy: 'Paste a Mainnet address and get its quantum exposure report.' },
    { ...link('Settle a transaction', '/#demo'), copy: 'Run a real one on Edgenet, in about 3 seconds. No sign-up needed.' },
    { ...link('Generate a quantum-safe wallet', '/wallet'), copy: 'Make an ML-DSA-44 key and see its Solana address.' },
  ],
  partnersLabel: 'Built on',
  partners: ['ML-DSA-44', 'TransactionV2', 'Solana Edgenet', 'BLAKE3', 'ML-DSA-65'],
};

/** Three things to try, below the first screen. Each one runs for real when opened. */
export const tryIt = {
  eyebrow: 'Try it',
  title: 'Three things you can run right now',
  items: [
    { ...link('Set an agent’s spending limit', '/agent'), figure: 'limit', tag: 'Solana Edgenet · Test SOL', body: 'Sign a limit with ML-DSA-65. Then watch one payment settle and an overspend get refused.' },
    { ...link('Pay for an API call', '/directory'), figure: 'price', tag: 'Solana Edgenet · Test SOL', body: 'Three working APIs behind HTTP 402. No account or API key, just a payment for each call.' },
    { ...link('Get your wallet’s risk score', '/check'), figure: 'grade', tag: 'Read-only · No signature', body: 'Paste a Mainnet address. The grade, A to F, shows how much SOL sits on an exposed key.' },
  ],
} as const;

export const help = {
  eyebrow: 'Who it is for',
  title: 'For teams whose Solana keys have to last',
  items: [
    {
      title: 'Solana teams', action: link('Inspect a v2 transaction', '/inspector'),
      lead: 'Test the v2 path before it reaches Mainnet.',
      body: 'TransactionV2 changes signature sizes, signer addresses and transaction IDs. Code that expects a 64-byte Ed25519 signature will need work. Edgenet is the place to find out where.',
    },
    {
      title: 'Wallet and custody developers', action: link('Generate a wallet', '/wallet'),
      lead: 'New keys, new addresses, much larger signatures.',
      body: 'An ML-DSA-44 public key is 1,312 bytes, so its Solana address is a hash of the key instead of the key itself. @pq402xyz/sdk derives the keys and addresses, and builds, signs and decodes TransactionV2 in Node.js or the browser.',
    },
    {
      title: 'API and agent developers', action: link('Charge for an API', '/docs#charge'),
      lead: 'Paid requests, settled with quantum-safe signatures.',
      body: 'One use that works today is x402. A server answers with a price, an AI agent signs a payment, and the facilitator settles it on Edgenet. The SDK covers both sides.',
    },
  ],
};
export const why = {
  eyebrow: 'Why it matters',
  title: 'Your Solana address is your public key. That is the problem.',
  body: 'An ordinary computer can’t work back from your address to your secret key. A large enough quantum computer could, and every address is already public. None is publicly known to exist, but changing the signatures on a live network takes years, so the work starts now. Solana 3.0 is targeted for February 2027.',
  action: link('Check your wallet', '/check'),
};

export const questions = {
  eyebrow: 'FAQ',
  title: 'Straight answers',
  items: [
    { question: 'What is PQ402?', answer: 'Tools for quantum-safe wallets, transactions and payments on Solana. A TypeScript SDK creates ML-DSA-44 keys and signs TransactionV2. A facilitator checks each transaction, adds the second signature, pays the network fee and settles it on Edgenet.' },
    { question: 'Why does Solana need quantum-safe signatures?', answer: 'An ordinary Solana wallet address is its Ed25519 public key, so every address already shows what a quantum attacker would need. Shor’s algorithm, on a large enough quantum computer, turns that public key into the secret key. No such machine is publicly known to exist. ML-DSA-44 has no known efficient quantum attack.' },
    { question: 'Does it run on Mainnet?', answer: 'Quantum-safe settlement doesn’t: it runs on Edgenet, Solana’s post-quantum test cluster, because Mainnet doesn’t accept TransactionV2 yet. Bridge Mode takes real SOL or USDC payments on Mainnet, with a limit. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. It doesn’t make a Mainnet wallet or transfer quantum-safe.' },
    { question: 'Which cryptography?', answer: 'ML-DSA, standardized by NIST as FIPS 204, through the open-source @noble/post-quantum library. ML-DSA-44 signs transactions. ML-DSA-65 signs authorizations and receipts.' },
    { question: 'Where does x402 fit?', answer: 'It is one use case: AI agents paying for APIs over HTTP. The standard @x402/svm package accepts v0 and v1 Solana transactions, not v2, the format that carries ML-DSA-44. The PQ402 SDK and facilitator handle v2.' },
    { question: 'Can I use it now?', answer: 'Yes. The demo on this page settles a real transaction on Edgenet. For your own code, install the SDK with npm install @pq402xyz/sdk and follow the docs. The facilitator API is live on pq402.com, and the source is on GitHub at https://github.com/pq402/pq402.' },
  ],
};

export const services = {
  eyebrow: 'What we are building',
  title: 'Sign it, settle it, prove it',
  items: [
    { title: '@pq402xyz/sdk', tag: 'Open source, MIT', points: ['ML-DSA-44 wallets and Solana addresses', 'Two ML-DSA-44 signers, no Ed25519', 'BLAKE3 transaction IDs you can recompute'], action: link('Read the docs', '/docs'),
      command: install },
    { title: 'Facilitator API', tag: 'Live on Edgenet', points: ['Checks every transaction before signing', 'Pays the fee and settles on Edgenet', 'Returns an ML-DSA-65 receipt'], action: link('Try the API', '/playground'),
      command: 'curl https://pq402.com/api/v1/supported' },
    { title: 'Mainnet Bridge Mode', tag: 'Beta, real money', points: ['Real SOL or USDC, sent with Ed25519', 'ML-DSA-65 authorization and receipt', 'The transfer isn’t quantum-safe'], action: link('Read the limits', '/docs#bridge'),
      command: '' },
  ],
};

export const features = {
  eyebrow: 'Under the hood',
  title: 'Quantum-safe from the key to the receipt',
  items: [
    { title: 'Zero Ed25519 signatures', body: 'On Edgenet, the sender and the fee payer both sign with ML-DSA-44. Neither signature relies on an elliptic curve.' },
    { title: 'Two signers, one envelope', body: 'Each ML-DSA-44 signature travels with its key: 3,734 bytes. Two of them and the message come to 7,632, inside the 8,192-byte limit.' },
    { title: 'IDs you can recompute', body: 'A v2 transaction is identified by a BLAKE3 hash of its message. Hash it yourself and compare.' },
    { title: 'Signed receipts', body: 'Each settlement returns an ML-DSA-65 receipt with a 3,309-byte signature. Store it and verify it offline.' },
    { title: 'Used once', body: 'Each transaction ID is reserved before broadcast. If the safeguard can’t be reached, nothing settles.' },
    { title: 'Open-source crypto', body: 'Signing uses @noble/post-quantum, a small library you can read. We don’t write our own cryptography.' },
  ],
};

/** Figures from benchmarks/README.md. Rerun the benchmark before changing one, and change both. */
export const benchmarks = {
  eyebrow: 'Benchmarks',
  title: 'Measured, not estimated',
  items: [
    { value: '0.24', unit: 'ms', label: 'ML-DSA-44 sign', detail: 'Median' },
    { value: '0.10', unit: 'ms', label: 'ML-DSA-44 verify', detail: 'Median' },
    { value: '7,632', unit: 'B', label: 'TransactionV2 (0x82), two ML-DSA-44 signers', detail: 'Under Edgenet’s 8,192 B limit' },
    { value: '0', unit: '', label: 'Ed25519 signers', detail: 'In a TransactionV2 payment on Edgenet' },
  ],
  note: 'Measured on Apple M4 Max · Node.js v24.10.0',
  action: link('Run the benchmark yourself', `${GITHUB}/tree/main/benchmarks`),
};

/** Only the first stage works today. Before moving anything into it, check that it has shipped. */
export const roadmap = {
  eyebrow: 'Roadmap',
  title: 'What works now, and what comes next',
  stages: [
    { state: 'live', label: 'Live', when: 'Shipped', version: 'v0.7.0', lead: 'Quantum-safe payments on Edgenet, a bridge for Mainnet, and tools for agents.', points: [
      'TransactionV2 (0x82) with two ML-DSA-44 signers, on Solana Edgenet',
      'Mainnet Bridge Mode for SOL and USDC, with ML-DSA-65 receipts. Transfers settle with Ed25519',
      'Paid API answers encrypted with ML-KEM-768 (FIPS 203), on request',
      'Prepaid agent sessions: off-chain ML-DSA-65 vouchers, settled against a deposit on Edgenet',
      'Paywalls for Next.js, Hono and Express, and payment tools for OpenAI and Anthropic models',
      'Signed settlement webhooks, and optional reviews by @qavvi/capsules named in the receipt',
      'PQ402 Pay: payment links, checkouts, split payments and public receipts, paid straight to the seller’s wallet',
      'Risk scores, A to F, for one wallet or 25 at once',
    ] },
    { state: 'planned', label: 'Planned', when: 'Not built yet', version: 'v0.8', lead: 'More ways to hold keys, settle and connect agents.', points: [
      'Winternitz (WOTS+) vault for post-quantum custody on Mainnet',
      'Routing across more than one facilitator',
      'Adapters for more AI agent frameworks',
    ] },
    { state: 'target', label: 'Target', when: 'February 2027', version: 'v1.0', lead: 'Native ML-DSA on Mainnet, once Solana activates SIMD-0759.', points: [
      'TransactionV2 with ML-DSA signatures on Solana Mainnet',
      'Zero Ed25519 signers',
      'A drop-in cutover for apps that use PQ402',
    ] },
  ],
  note: 'v0.8 and v1.0 are plans, not promises, and nothing in them works today. SIMD-0759 was merged on 17 December 2026 and is accepted for implementation in Solana 3.0. February 2027 is Solana’s target. The Mainnet feature gate isn’t assigned yet, and the date depends on core developers activating it.',
  more: [link('Solana’s status page', 'https://solana.com/upgrades/post-quantum-transaction-signing'), link('the full timeline', '/quantum#roadmap')],
};

export const demo = {
  eyebrow: 'Live demo',
  title: 'Settle a quantum-safe Solana transaction in 3\u00a0seconds',
  body: 'Generate an ML-DSA-44 wallet, fund it on Edgenet and settle a TransactionV2 with zero Ed25519 signatures. Then inspect the BLAKE3 transaction ID and the ML-DSA-65 receipt. It is a real transaction, made in this browser with test SOL. Timing depends on Edgenet and your connection.',
  action: 'Run the demo',
  busy: 'Running the demo',
  sdk: '@pq402xyz/sdk is open source.',
  sdkLink: 'Get it on GitHub',
  sdkHref: GITHUB,
};

export const feed = {
  eyebrow: 'Live settlements',
  title: 'Every row is a real settlement',
  body: 'The latest payments the hosted facilitator settled, newest first. Open one to check it yourself.',
  action: 'Settle a live Edgenet tx',
  busy: 'Settling',
  note: 'Edgenet payments use test SOL and have no Ed25519 signer. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.',
};

export const budget = {
  eyebrow: 'The byte budget',
  title: 'Quantum-safe signatures are 57 times bigger. TransactionV2 makes room.',
  body: 'An Ed25519 signer takes 65 bytes in TransactionV2. An ML-DSA-44 signer takes 3,734. PQ402 uses two: the agent, and the facilitator that pays the fee. Pick a limit to see what fits.',
  note: 'One SOL transfer, measured in the TransactionV2 layout. Legacy and v1 transactions don’t accept ML-DSA-44 at any size: their limits are here for scale. Edgenet runs the 8,192-byte limit today. Mainnet’s is 4,096.',
  more: link('Compare the signature schemes', '/quantum#schemes'),
};

export const flow = {
  eyebrow: 'How it works',
  title: 'Three steps, no Ed25519',
  items: [
    { step: 'Make a key', who: 'Your wallet', body: 'An ML-DSA-44 public key is too long to be an address, so SHA-256 shortens it to 32 bytes. The key is made in your browser or server.', message: 'deriveMlDsa44Keypair()' },
    { step: 'Sign the transaction', who: 'Your wallet', body: 'Your signature and your public key travel together inside a TransactionV2, with room left for a second signer.', message: 'TransactionV2, 0x82' },
    { step: 'Settle and get proof', who: 'PQ402', body: 'PQ402 checks the transaction, adds the second signature, pays the fee and settles. You get a signed receipt you can check offline.', message: 'POST /api/v1/settle' },
  ],
};

export const networks = {
  eyebrow: 'Mainnet and Edgenet',
  title: 'Same Solana, two different locks',
  labels: ['Signature', 'Your address', 'Size limit', 'With PQ402 today', 'SOL', 'Quantum-safe'],
  items: [
    { name: 'Mainnet', tag: 'Where your funds are', lead: 'Protected by an elliptic curve', values: ['Ed25519, 64 bytes', 'The public key itself', '4,096 bytes', 'Bridge Mode: signed proof', 'Real', 'No'], action: link('Check your wallet', '/check') },
    { name: 'Edgenet', tag: 'Solana’s post-quantum test network', lead: 'Protected by a lattice', values: ['ML-DSA-44, 2,420 bytes', 'A hash of the public key', '8,192 bytes', 'Settle transactions', 'Test only', 'Yes, both signers'], action: link('Settle a transaction', '/#demo') },
  ],
  note: 'Mainnet can’t accept ML-DSA-44 yet. Support is expected with Solana 3.0 in February 2027. Existing wallets won’t convert: owners will need to move funds to a new address.',
  more: link('See the timeline', '/quantum#roadmap'),
};

export const closing = { title: 'Settle your first quantum-safe Solana transaction.', action: link('Open the playground', '/playground') };
