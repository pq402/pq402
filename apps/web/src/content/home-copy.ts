import type { HomeCopy } from '@/components/redesign/types';
import { GITHUB } from './site-map';

/** Homepage and 404 copy. Every claim has its source in ../../CLAIMS.md. */
const mainnet = 'Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.';

export const home: HomeCopy = {
  meta: {
    title: 'PQ402: post-quantum payments on Solana',
    description: 'Payment infrastructure for humans and AI agents. Sell with checkout links, charge for APIs by the request and get a signed ML-DSA-65 receipt for every payment.',
  },
  nav: {
    home: 'PQ402 home',
    open: 'Open menu',
    close: 'Close menu',
    cta: { label: 'Create checkout link', href: '/pay' },
    github: 'PQ402 on GitHub',
  },
  hero: {
    title: 'Post-quantum payments on Solana',
    lead: 'Sell to humans and AI agents with checkout links, or charge for your API by the request. Every payment returns a receipt signed with ML-DSA-65.',
    primary: { label: 'Run a live payment', href: '/playground#demo' },
    secondary: { label: 'Create a checkout link', href: '/pay' },
    note: mainnet,
    pill: { title: 'Dual ML-DSA-44', detail: '8,192-byte TxV2' },
    from: 'Buyer or agent',
    via: 'PQ402',
    to: 'Seller',
    artLabel: 'A payment drawn in dots, moving from a buyer or agent through PQ402 to the seller.',
  },
  steps: {
    stackLabel: 'Works with the stack you already run',
    stack: ['Solana', 'Anchor', 'Next.js', 'MCP', 'TypeScript', 'Rust'],
    title: 'Live in three steps',
    lead: 'Go from a price to a signed receipt that your finance team can verify offline.',
    items: [
      { title: 'Set a price', body: 'Create a checkout link, or put a price on a route in Next.js, Hono or Express.' },
      { title: 'The buyer or agent signs', body: 'Their key signs one exact transfer. Nobody else can change the amount or the recipient.' },
      { title: 'Settle and get a receipt', body: 'PQ402 verifies the payment, confirms it on Solana and signs an ML-DSA-65 receipt.' },
    ],
  },
  showcase: {
    title: 'Use PQ402 from your browser',
    lead: 'Open a checkout, follow a paid tool call, grade a wallet or scan a repository.',
    label: 'PQ402 products',
    tabs: {
      checkout: {
        tab: 'Checkout Link',
        heading: 'A checkout that pays your wallet directly',
        detail: 'Share the link or embed it on your site. Buyers pay in SOL or USDC, and every order gets a signed receipt.',
        action: { label: 'Create a checkout link', href: '/pay' },
      },
      agent: {
        tab: 'Agent Paywall',
        heading: 'Charge for every tool call',
        detail: 'The server answers HTTP 402 with a price. The calling program pays in test SOL on Edgenet, then gets its result.',
        action: { label: 'Open the sandbox', href: '/sandbox' },
      },
      wallet: {
        tab: 'Wallet Check',
        heading: 'A quantum risk grade for any Solana address',
        detail: 'Grades run from A to F, based on whether Mainnet exposes the public key and how much SOL it holds.',
        action: { label: 'Check a wallet', href: '/check' },
      },
      scanner: {
        tab: 'Repo Scanner',
        heading: 'Find the lines TransactionV2 will break',
        detail: 'Static heuristic checks read a public GitHub repository for code that assumes the old sizes and address rules.',
        action: { label: 'Scan a repository', href: '/readiness' },
      },
    },
  },
  capabilities: {
    title: 'Products for every side of a payment',
    lead: 'Sell to people, charge software by the request and get your code ready for Solana 3.0.',
    items: [
      { title: 'Checkout Links', tag: 'SOL and USDC', body: 'A hosted payment page for a product or an order. The money goes straight to your wallet.', label: 'Create a link', href: '/pay' },
      { title: 'HTTP 402 Paywalls', tag: '@pq402xyz/sdk', body: 'Unpaid requests get your price. Paid requests reach your handler after settlement.', label: 'Charge for an API', href: '/docs/paywalls' },
      { title: 'MCP Agent Server', tag: '@pq402xyz/mcp', body: 'Five tools let Claude, Cursor or any MCP client pay with Edgenet test SOL, under a cap you set.', label: 'Connect an agent', href: '/docs/mcp' },
      { title: 'Wallet Readiness', tag: 'Grades A to F', body: 'See whether an address has exposed its Ed25519 key on Mainnet. No wallet connection needed.', label: 'Check a wallet', href: '/check' },
      { title: 'Repo Scanner', tag: 'pq402 scan', body: 'Flags code that larger transactions and ML-DSA wallets will change, on the web or in CI.', label: 'Scan a repository', href: '/readiness' },
      { title: 'Hosted Facilitator', tag: '/api/v1', body: 'Verifies, co-signs and settles Edgenet payments, and pays the network fee. No API key.', label: 'Read the API reference', href: '/docs/api' },
    ],
  },
  integrations: {
    title: 'Connect once, settle on either network',
    lead: 'Payments arrive from browsers, servers and agents. PQ402 verifies each one and signs its receipt.',
    inLabel: 'Where payments start',
    outLabel: 'Where they settle and show up',
    center: { title: 'PQ402', body: 'Verify, settle, sign the receipt' },
    inputs: [
      { title: 'AI Agents (MCP)', body: 'Claude, Cursor and MCP clients' },
      { title: 'Next.js & Express', body: 'Paywalls for your routes' },
      { title: 'Browser Wallets', body: 'SOL and USDC on Mainnet' },
      { title: 'Checkout Links', body: 'Shared or embedded' },
      { title: 'CLI & Scripts', body: 'Pay from a terminal' },
      { title: 'Custom APIs', body: 'POST /api/v1/settle' },
    ],
    outputs: [
      { title: 'Solana Edgenet', body: 'Dual ML-DSA-44 TxV2' },
      { title: 'Mainnet Bridge', body: 'ML-DSA-65 receipts' },
      { title: '@qavvi/capsules', body: 'Optional integration for payers' },
      { title: 'Public live feed', body: '/status#feed' },
    ],
    note: mainnet,
  },
  security: {
    title: 'What protects a PQ402 payment',
    lead: 'Private keys stay with their owners. PQ402 signs only with its own, for network fees and receipts.',
    cards: [
      { title: 'Zero Ed25519 signers on Edgenet', body: 'The buyer and the fee payer both sign with ML-DSA-44, standardized by NIST in FIPS 204.' },
      { title: 'Your keys never leave your device', body: 'Signing happens in your wallet or your code. PQ402 never asks for a seed or private key.' },
      { title: 'Clear Mainnet Bridge boundaries', body: mainnet },
    ],
    items: [
      { title: 'Single-use payments', body: 'Each transaction pays for one request' },
      { title: 'Offline receipt checks', body: 'Verify ML-DSA-65 with no connection' },
      { title: 'Agent spending limits', body: 'Overspends are refused before co-signing' },
      { title: 'Encrypted answers', body: 'ML-KEM-768 to the buyer’s key, on request' },
    ],
    links: [
      { label: 'Who holds the keys', href: '/quantum#trust' },
      { label: 'Replay protection', href: '/quantum#replay' },
      { label: 'Receipt Verifier', href: '/verify' },
      { label: 'Live status', href: '/status' },
    ],
    action: { label: 'Read security docs', href: '/quantum' },
  },
  tiers: {
    title: 'Start hosted or run it yourself',
    lead: 'The hosted API and your own facilitator speak the same protocol, and the code is open source.',
    items: [
      {
        name: 'Hosted Facilitator', scope: 'For the fastest start', price: '$0', unit: 'no protocol fee in beta',
        points: ['No account or API key to call it', 'Edgenet network fees paid by PQ402', 'SOL and USDC through Mainnet Bridge'],
        action: { label: 'Try the API', href: '/playground' },
      },
      {
        name: 'SDK & MCP Server', scope: 'For apps and agents', price: 'MIT', unit: 'open source on npm', featured: true,
        points: ['Paywalls for Next.js, Hono and Express', 'ML-DSA-44 wallets and TransactionV2', 'Five MCP tools for Claude and Cursor'],
        action: { label: 'Install the SDK', href: '/docs/quickstart' },
      },
      {
        name: 'Self-Hosted', scope: 'For your own infrastructure', price: 'Custom', unit: 'your servers, your keys',
        points: ['The SDK’s facilitator on your servers', 'Replay protection in your own Redis', 'Verification in Rust with pq402-wire'],
        action: { label: 'Read the self-hosting guide', href: `${GITHUB}/blob/main/packages/sdk/README.md#run-your-own-facilitator` },
      },
    ],
  },
  faq: {
    title: 'Before you integrate',
    lead: 'Custody, cryptography and the network your money moves on.',
    action: { label: 'Read the documentation', href: '/docs' },
    items: [
      { question: 'Can I take real payments today?', answer: `Yes. Checkout links and API paywalls accept SOL and USDC on Mainnet, in beta. ${mainnet} Native post-quantum transfers run on Solana Edgenet with test SOL.` },
      { question: 'Who holds the money?', answer: 'Checkout and paywall payments go straight from the buyer’s wallet to the seller’s. Prepaid agent sessions work differently: PQ402 holds a deposit of Edgenet test SOL until the session closes, then refunds what wasn’t spent.' },
      { question: 'Which cryptography does PQ402 use?', answer: 'ML-DSA, the signature standard NIST published as FIPS 204. ML-DSA-44 signs Edgenet transactions, and ML-DSA-65 signs authorizations and receipts. Paid API answers can also be encrypted with ML-KEM-768. The TypeScript SDK runs on the open-source @noble/post-quantum library.' },
      { question: 'How does PQ402 work with x402 and HTTP 402?', answer: 'PQ402 keeps the x402 request flow: the server answers HTTP 402 with a price, and the client pays and retries. It adds TransactionV2, the Solana format that carries ML-DSA signatures, and a signed receipt. Buyers and sellers both use the PQ402 SDK.' },
      { question: 'Why does Solana need new signatures?', answer: 'An ordinary Solana address is an Ed25519 public key. Shor’s algorithm, on a large enough quantum computer, could recover the secret key from it. No such machine is publicly known to exist, and Solana targets February 2027 for ML-DSA signatures on Mainnet.' },
    ],
  },
  final: {
    title: 'Take your first post-quantum payment',
    lead: 'Settle a live transaction on Solana Edgenet from your browser. Then see what TransactionV2 will change in your code.',
    primary: { label: 'Try live demo', href: '/playground#demo' },
    secondary: { label: 'Scan your repo', href: '/readiness' },
    checks: ['No account or API key', 'Test SOL included', 'Open source, MIT license'],
  },
  footer: {
    tagline: 'Post-quantum payment rails for Solana.',
    note: `Beta. Native payments settle on Solana Edgenet, where SOL has no value. ${mainnet}`,
    top: 'Back to top',
  },
  notFound: {
    code: 'HTTP 404',
    title: 'Wrong status code',
    lead: 'We speak HTTP 402, not 404. Nothing is served at this address, so try one of these pages.',
    suggestion: 'Closest match',
    links: [
      { label: 'Checkout Links', href: '/pay' },
      { label: 'Documentation', href: '/docs' },
      { label: 'API Playground', href: '/playground' },
      { label: 'Status', href: '/status' },
    ],
  },
};
