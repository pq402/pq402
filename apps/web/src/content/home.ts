import type { SocialIcon } from '@/components/social-icons';
import { CRATE, GITHUB, NPM, X } from './site-map';
import { install } from './snippets';

/**
 * Home page copy. Navigation and footer links live in site-map.ts.
 * Technical figures were checked on 2026-12-23 against SIMD-0759, SIMD-0742, SIMD discussion #763,
 * @x402/svm 2.35.0 and @noble/post-quantum 0.8.1. Sources: ../../CLAIMS.md
 */
const link = (label: string, href: string) => ({ label, href });

export const cta = link('Create checkout link', '/pay');

/** Icon links in the menu. The footer has the first two. */
export const socials: { icon: SocialIcon; label: string; href: string }[] = [
  { icon: 'x', label: 'PQ402 on X', href: X }, { icon: 'github', label: 'PQ402 on GitHub', href: GITHUB },
  { icon: 'npm', label: 'npm', href: NPM }, { icon: 'crate', label: 'pq402-wire on crates.io', href: CRATE },
];

/** The introduction and the links are in components/home/content.ts. */
export const hero = {
  title: ['Accept post-quantum', 'payments on Solana'],
  commands: [
    { label: 'Install the SDK', text: install },
    { label: 'Call the live API', text: 'curl https://pq402.com/api/v1/status' },
  ],
  partnersLabel: 'Built on',
  partners: ['ML-DSA-44', 'TransactionV2', 'Solana test network', 'BLAKE3', 'ML-DSA-65'],
};

export const help = {
  eyebrow: 'Who it is for',
  title: 'Payments for businesses, developers and agents',
  items: [
    {
      title: 'Businesses and SaaS', action: link('Create checkout link', '/pay'),
      lead: 'Sell on Solana with a link.',
      body: 'Share a hosted checkout or open it as a modal on your own site. Buyers pay in SOL or USDC, and the money goes straight to your wallet. Webhooks and receipts are signed with ML-DSA-65, so your records can be verified offline.',
    },
    {
      title: 'APIs and AI agents', action: link('Charge for an API', '/docs/paywalls'),
      lead: 'Charge by the request.',
      body: 'Put a price on any route in Next.js, Hono or Express. The buyer gets an HTTP 402 with your terms, signs the payment and gets the answer. Agents can pay without an account, an API key or a card on file.',
    },
    {
      title: 'Wallets and custody', action: link('Generate a wallet', '/wallet'),
      lead: 'Add post-quantum accounts.',
      body: '@pq402xyz/sdk derives ML-DSA-44 keys and Solana addresses, then builds, signs and decodes TransactionV2 in Node.js or the browser. The key format, address hash and signature layout are handled for you.',
    },
    {
      title: 'Solana teams', action: link('Scan a repository', '/readiness'),
      lead: 'Find what Solana 3.0 will change in your code.',
      body: 'TransactionV2 brings larger signatures, hashed addresses and new transaction IDs. Scan a public repository for the lines that assume the old sizes, then test the fix on the test network.',
    },
  ],
};
export const why = {
  eyebrow: 'Why post-quantum',
  title: 'Your Solana address is your public key',
  body: 'A large enough quantum computer could turn that key into the secret that controls the wallet. Solana is replacing its signatures to close the gap and targets February 2027 for Mainnet. PQ402 lets you build with the new signatures now.',
  action: link('Check your wallet', '/check'),
};

export const questions = {
  eyebrow: 'FAQ',
  title: 'Common questions',
  items: [
    { question: 'What is PQ402?', answer: 'Payment infrastructure for Solana with post-quantum signatures. Businesses use it to sell through checkout links. Developers use it to charge for APIs. AI agents use it to pay for both, with a signed receipt each time.' },
    { question: 'Can I take real payments today?', answer: 'Yes. Checkout links and Mainnet Bridge Mode accept SOL and USDC in beta. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt. Native post-quantum transfers run on Solana’s post-quantum test network.' },
    { question: 'Who holds the money?', answer: 'Checkout payments go from the buyer’s wallet to yours. PQ402 charges no protocol fee in beta. Prepaid agent sessions work differently: PQ402 holds the test SOL deposit until the session closes.' },
    { question: 'Why does Solana need new signatures?', answer: 'An ordinary Solana address is an Ed25519 public key. Shor’s algorithm, on a large enough quantum computer, could recover the secret key from it. No such machine is publicly known to exist. ML-DSA has no known efficient quantum attack.' },
    { question: 'Which cryptography does PQ402 use?', answer: 'ML-DSA, the signature standard NIST published as FIPS 204. ML-DSA-44 signs transactions, and ML-DSA-65 signs authorizations and receipts. ML-KEM-768 encrypts paid API answers. All of it runs on the open-source @noble/post-quantum library.' },
    { question: 'How does PQ402 work with x402?', answer: 'PQ402 uses the same HTTP 402 flow and adds TransactionV2, the Solana format that carries ML-DSA signatures. Buyers and sellers use the PQ402 SDK, which covers both sides. Sellers who host their own paywall can also take standard x402 payments in USDC. Those use Ed25519 alone, with no ML-DSA authorization and no receipt.' },
  ],
};

export const services = {
  eyebrow: 'For developers',
  title: 'Add post-quantum payments to your product',
  items: [
    { title: '@pq402xyz/sdk', tag: 'Open source, MIT', points: ['Pay for a request or charge for one', 'Middleware for Next.js, Hono and Express', 'ML-DSA-44 wallets and TransactionV2'], action: link('Read the docs', '/docs'),
      command: install },
    { title: 'Facilitator API', tag: 'Live on the test network', points: ['Verifies each payment before it signs', 'Pays the network fee and settles', 'Returns an ML-DSA-65 receipt'], action: link('Try the API', '/playground'),
      command: 'curl https://pq402.com/api/v1/supported' },
    { title: 'Mainnet Bridge Mode', tag: 'SOL and USDC, beta', points: ['Accepts real SOL and USDC', 'ML-DSA-65 authorization and receipt', 'Transfers settle with Ed25519 today'], action: link('Read the guide', '/docs/bridge'),
      command: '' },
  ],
};

export const features = {
  eyebrow: 'Security',
  title: 'What protects a PQ402 payment',
  items: [
    { title: 'Post-quantum signers', body: 'On the test network, the buyer and the fee payer both sign with ML-DSA-44, the NIST standard. The transaction has no Ed25519 signature.' },
    { title: 'Permanent receipts', body: 'Every PQ402 settlement returns a receipt signed with ML-DSA-65. Anyone can verify it offline.' },
    { title: 'Replay protection', body: 'Each transaction ID is reserved before it is broadcast, so one payment buys one request.' },
    { title: 'Encrypted answers', body: 'A paid API can encrypt its answer to the buyer’s ML-KEM-768 key before sending it.' },
    { title: 'Spending limits', body: 'An owner signs a limit for an agent. The facilitator refuses any payment above it before co-signing.' },
    { title: 'Open source', body: 'The SDK, the facilitator and the transaction format are public. Signing runs on @noble/post-quantum.' },
  ],
};

/** Figures from benchmarks/README.md. Rerun the benchmark before changing one, and change both. */
export const benchmarks = {
  eyebrow: 'Benchmarks',
  title: 'Post-quantum signing in 0.24 milliseconds',
  items: [
    { value: '0.24', unit: 'ms', label: 'ML-DSA-44 sign', detail: 'Median' },
    { value: '0.10', unit: 'ms', label: 'ML-DSA-44 verify', detail: 'Median' },
    { value: '7,632', unit: 'B', label: 'TransactionV2 (0x82), two ML-DSA-44 signers', detail: 'Under the test network’s 8,192 B limit' },
    { value: '0', unit: '', label: 'Ed25519 signers', detail: 'In a TransactionV2 payment on the test network' },
  ],
  note: 'Measured on Apple M4 Max · Node.js v24.10.0',
  action: link('Run the benchmark', `${GITHUB}/tree/main/benchmarks`),
};

/** Only the first stage works today. Before moving anything into it, check that it has shipped. */
export const roadmap = {
  eyebrow: 'Roadmap',
  title: 'Live today, native on Mainnet next',
  stages: [
    { state: 'live', label: 'Live', when: 'Shipped', version: 'v0.12.0', lead: 'Checkout links, API paywalls and agent payments, with SOL and USDC on Mainnet.', points: [
      'Checkout links, split payments and public receipts, paid straight to the seller’s wallet',
      'Mainnet Bridge Mode for SOL and USDC, with ML-DSA-65 receipts. Transfers settle with Ed25519',
      'TransactionV2 (0x82) with two ML-DSA-44 signers, in the local simulator and on Solana’s test network while it runs',
      'Paywalls for Next.js, Hono and Express, and payment tools for OpenAI and Anthropic models',
      'Prepaid agent sessions: off-chain ML-DSA-65 vouchers, settled against a test SOL deposit',
      'Instant access: a checkout can deliver a link, license key or text, encrypted to the buyer’s ML-KEM-768 key',
      'Paid API answers encrypted with ML-KEM-768 (FIPS 203), on request',
      'Access by receipt: paid routes that check an ML-DSA-65 receipt and the payer’s proof offline',
      'Signed settlement webhooks, and an optional integration with @qavvi/capsules',
      'A Solana 3.0 readiness scanner with a GitHub Action, and wallet risk scores from A to F',
    ] },
    { state: 'planned', label: 'Planned', when: 'In planning', version: 'v0.13', lead: 'More ways to hold keys, route payments and connect agents.', points: [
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
  note: 'From post-quantum authorization to native on-chain signing. v0.12.0 is live. v0.13 and v1.0 are planned and not available yet. SIMD-0759 was merged on 17 December 2026 and is accepted for implementation in Solana 3.0. Solana targets February 2027; Mainnet activation is not scheduled yet.',
  more: [link('Solana’s status page', 'https://solana.com/upgrades/post-quantum-transaction-signing'), link('the full timeline', '/quantum#roadmap')],
};

export const demo = {
  eyebrow: 'Live demo',
  title: 'Settle a post-quantum payment from your browser',
  body: 'One click creates an ML-DSA-44 wallet, funds it with test SOL and settles a real transaction on the Solana test network. You get the BLAKE3 transaction ID and a signed receipt. Most runs take a few seconds.',
  endedEyebrow: 'Demo',
  endedTitle: 'How a post-quantum payment settles',
  endedBody: 'This demo ran on the Solana test network, which has ended. Run npx @pq402xyz/sdk dev to make the same payment on your computer, with simulated money.',
  action: 'Run a live payment',
  busy: 'Settling the payment',
  sdk: '@pq402xyz/sdk is open source.',
  sdkLink: 'Get it on GitHub',
  sdkHref: GITHUB,
};

export const feed = {
  eyebrow: 'Live settlements',
  title: 'Payments settled by PQ402',
  body: 'Open any payment to see its transaction and verify its receipt.',
  action: 'Settle a live payment',
  busy: 'Settling',
  note: 'Test network payments use test SOL and ML-DSA-44 signers. Mainnet payments are Ed25519 transfers with an ML-DSA-65 receipt.',
};

export const budget = {
  eyebrow: 'TransactionV2',
  title: 'A post-quantum signer needs 57 times the space. TransactionV2 makes room.',
  body: 'An Ed25519 signer takes 65 bytes in TransactionV2. An ML-DSA-44 signer takes 3,734, key included. A PQ402 payment carries two: the buyer, and the facilitator that pays the fee. Choose a limit to see what fits.',
  note: 'One SOL transfer, measured in the TransactionV2 layout. Older limits are shown for scale. The test network’s limit is 8,192 bytes, and Mainnet’s is 4,096 today.',
  more: link('Compare the signature schemes', '/quantum#schemes'),
};

export const flow = {
  eyebrow: 'How it works',
  title: 'How a post-quantum payment settles',
  items: [
    { step: 'Create a wallet', who: 'Buyer', body: 'The buyer’s browser or server makes an ML-DSA-44 key. SHA-256 shortens the public key into a 32-byte Solana address.', message: 'deriveMlDsa44Keypair()' },
    { step: 'Sign the payment', who: 'Buyer', body: 'The buyer signs a TransactionV2 for the exact price and recipient. The envelope leaves room for a second signer.', message: 'TransactionV2, 0x82' },
    { step: 'Settle and issue a receipt', who: 'PQ402', body: 'PQ402 verifies the payment, co-signs it, pays the network fee and settles it. Both sides get a receipt they can verify offline.', message: 'POST /api/v1/settle' },
  ],
};

export const networks = {
  eyebrow: 'Networks',
  title: 'Real payments on Mainnet, native post-quantum on the test network',
  labels: ['Transfer signature', 'Address', 'Transaction limit', 'PQ402 adds', 'Assets', 'Post-quantum transfer'],
  items: [
    { name: 'Solana Mainnet', tag: 'Bridge Mode, beta', lead: 'Elliptic curve signatures today', values: ['Ed25519, 64 bytes', 'The public key', '4,096 bytes', 'ML-DSA-65 authorization and receipt', 'SOL and USDC', 'Solana targets February 2027'], action: link('Create checkout link', '/pay') },
    { name: 'Solana test network', tag: 'Post-quantum test network', lead: 'Lattice signatures, both signers', values: ['ML-DSA-44, 2,420 bytes', 'A hash of the public key', '8,192 bytes', 'Co-signature, settlement and receipt', 'Test SOL', 'Yes, both signers'], action: link('Run a live payment', '/playground#demo') },
  ],
  note: 'Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.',
  more: link('See Solana’s timeline', '/quantum#roadmap'),
};

export const closing = { title: 'Start accepting post-quantum payments on Solana.', action: link('Create checkout link', '/pay') };
