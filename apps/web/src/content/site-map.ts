/** Every page and link in the navigation, menu, footer and sitemap comes from here. The footer has its own selection. */
export type NavLink = { label: string; href: string };
const link = (label: string, href: string): NavLink => ({ label, href });

export const X = 'https://x.com/usepqpay';
export const GITHUB = 'https://github.com/pq402/pq402';
export const NPM = 'https://www.npmjs.com/package/@pq402xyz/sdk';
export const MCP_NPM = 'https://www.npmjs.com/package/@pq402xyz/mcp';
export const CRATE = 'https://crates.io/crates/pq402-wire';
export const EMAIL = 'dev@pq402.com';

/** A group with `href` is a plain link. */
export type NavGroup = { title: string; href?: string; links: NavLink[] };
export const groups: NavGroup[] = [
  { title: 'Product', links: [
    link('Run an Agent', '/agent'), link('Spending Limits', '/limits'), link('Checkout Links', '/pay'), link('Dashboard', '/pay/dashboard'), link('Agent Sandbox', '/sandbox'), link('Paid APIs', '/directory'),
    link('Wallet Check', '/check'), link('Readiness', '/readiness'), link('Receipt Verifier', '/verify'), link('Test Wallet', '/wallet'),
  ] },
  { title: 'Developers', links: [
    link('Documentation', '/docs'), link('Seller quickstart', '/docs/checkout'), link('Guide for agents', '/docs/agents'), link('API reference', '/docs/api'),
    link('Mainnet Bridge Mode', '/docs/bridge'), link('API Playground', '/playground'), link('Transaction Inspector', '/inspector'),
    link('@pq402xyz/sdk on npm', NPM), link('pq402-wire on crates.io', CRATE), link('SDK on GitHub', GITHUB),
  ] },
  { title: 'Network', links: [
    link('Status', '/status'), link('Live Feed', '/status#feed'), link('Payment Proof', '/proof'), link('Security Model', '/quantum'), link('Quantum Challenges', '/quantum/challenges'), link('Roadmap', '/docs/roadmap'),
  ] },
  { title: 'Pricing', href: '/#pricing', links: [] },
];

/** The footer's three columns. */
export const footer: NavGroup[] = [
  { title: 'Product', links: [link('Run an Agent', '/agent'), link('Spending Limits', '/limits'), link('Live Demo', '/#product'), link('Checkout Links', '/pay'), link('Dashboard', '/pay/dashboard'), link('Paid APIs', '/directory'), link('Agent Sandbox', '/sandbox'), link('Wallet Check', '/check'), link('Pricing', '/#pricing')] },
  { title: 'Developers', links: [
    link('Docs', '/docs'), link('API Playground', '/playground'), link('Transaction Inspector', '/inspector'), link('Receipt Verifier', '/verify'), link('Test Wallet', '/wallet'), link('Readiness', '/readiness'),
    link('GitHub', GITHUB), link('npm SDK', NPM), link('crates.io', CRATE),
  ] },
  { title: 'Network', links: [
    link('Live Feed', '/status#feed'), link('Status', '/status'), link('Payment Proof', '/proof'), link('Networks', '/docs/networks'), link('Agent Payments', '/docs/agents'), link('Discovery Files', '/docs/api#machine-readable'),
    link('Security Model', '/quantum#trust'), link('Quantum Challenges', '/quantum/challenges'), link('Optional @qavvi/capsules', '/docs/review'),
  ] },
];

/** Shown in the footer's bottom bar. */
export const legal: NavLink[] = [link('Privacy', '/privacy'), link('Terms', '/terms')];

export const pages = {
  pay: { path: '/pay', title: 'Checkout Links', description: 'Sell on Solana with a checkout link. Customers and AI agents pay in SOL or USDC, straight to your wallet, and every payment gets a signed receipt.' },
  payDashboard: { path: '/pay/dashboard', title: 'Dashboard', description: 'Your checkout links, settled payments and webhook deliveries, with accounting exports that include the signed proof of each payment.' },
  agent: { path: '/agent', title: 'Run an Agent', description: 'Give an AI agent a limit and a task. It buys live data with SOL from your wallet, or with free test SOL. The authorization and receipt are post-quantum.' },
  limits: { path: '/limits', title: 'Spending Limits', description: 'Set what an AI agent may pay by payment, day and seller, then watch real test payments go through or get blocked. Stop it with one button.' },
  sandbox: { path: '/sandbox', title: 'Agent Sandbox', description: 'Watch one program pay another for a tool call over MCP, from the price to the refund. Runs in your browser on Solana’s test network, with test SOL.' },
  directory: { path: '/directory', title: 'Paid APIs', description: 'Call three APIs that charge by the request over HTTP 402. Pay with test SOL on Solana’s test network and get each answer with a signed receipt.' },
  check: { path: '/check', title: 'Quantum Risk Score', description: 'Grade any Solana wallet from A to F by its exposed public key and the SOL it holds. Read-only, with no wallet connection.' },
  readiness: { path: '/readiness', title: 'Solana 3.0 Readiness', description: 'Scan a public GitHub repository for code that larger transactions, TransactionV2 and ML-DSA wallets will change. Static heuristic checks, not a security audit.' },
  verify: { path: '/verify', title: 'Receipt Verifier', description: 'Verify the ML-DSA-65 signature on any PQ402 receipt in your browser, online or offline.' },
  proof: { path: '/proof', title: 'Payment Proof', description: 'One x402 payment on the Solana test network, signed by buyer and fee payer with ML-DSA-44. Check the saved signatures and receipt in your browser.' },
  wallet: { path: '/wallet', title: 'Test Wallet', description: 'Create a post-quantum Solana wallet in your browser, with an ML-DSA-44 key, a Solana address and test SOL to spend.' },
  inspector: { path: '/inspector', title: 'Transaction Inspector', description: 'Decode a Solana TransactionV2 byte by byte: header, addresses, instructions and ML-DSA-44 signatures.' },
  playground: { path: '/playground', title: 'API Playground', description: 'Build, verify and settle a post-quantum Solana payment through the live PQ402 API, and copy each request as curl.' },
  status: { path: '/status', title: 'Status', description: 'Live PQ402 status: settlement on Mainnet and the test network, replay protection and response times.' },
  docs: { path: '/docs', title: 'Documentation', description: 'Add checkout links, API paywalls and agent payments to your product with @pq402xyz/sdk. Quickstarts, API reference and Mainnet Bridge Mode.' },
  quantum: { path: '/quantum', title: 'Security Model', description: 'How Solana is moving to post-quantum signatures, what PQ402 signs today, and who holds the keys in each mode.' },
  challenges: { path: '/quantum/challenges', title: 'Quantum Readiness Challenges', description: 'PQ402’s results in Solana’s ten Quantum Readiness Challenges: every score and rank, a faster Falcon-512 check and an SLH-DSA verifier, on the test network.' },
  privacy: { path: '/privacy', title: 'Privacy', description: 'What pq402.com processes, how long it keeps it and what it never collects.' },
  terms: { path: '/terms', title: 'Terms', description: 'Terms for using pq402.com, the hosted API and the MIT-licensed SDK during the beta.' },
} as const;
export type PageKey = keyof typeof pages;
