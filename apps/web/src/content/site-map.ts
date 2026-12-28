/** Every page and link in the navigation, menu, footer and sitemap comes from here. The menu lists every page; the footer has its own selection. */
export type NavLink = { label: string; href: string };
const link = (label: string, href: string): NavLink => ({ label, href });

export const X = 'https://x.com/pq402dev';
export const GITHUB = 'https://github.com/pq402/pq402';
export const NPM = 'https://www.npmjs.com/package/@pq402xyz/sdk';
export const MCP_NPM = 'https://www.npmjs.com/package/@pq402xyz/mcp';
export const CRATE = 'https://crates.io/crates/pq402-wire';
export const EMAIL = 'dev@pq402.com';

/** A group with `href` is a plain link in the header, and has its list in the menu. */
export type NavGroup = { title: string; href?: string; links: NavLink[] };
export const groups: NavGroup[] = [
  { title: 'Pay', href: '/pay', links: [
    link('Checkout Links', '/pay'), link('Dashboard', '/pay/dashboard'), link('Seller quickstart', '/docs#pay'),
  ] },
  { title: 'Tools', links: [
    link('Agent Sessions', '/agent'), link('Agent Sandbox', '/sandbox'), link('Paid APIs', '/directory'), link('Wallet Check', '/check'), link('Solana 3.0 Readiness', '/readiness'), link('Receipt Verifier', '/verify'), link('Test Wallet', '/wallet'), link('Transaction Inspector', '/inspector'),
    link('API Playground', '/playground'), link('Live Demo', '/#demo'),
  ] },
  { title: 'Developers', links: [
    link('Documentation', '/docs'), link('Guide for agents', '/docs#agents'), link('API reference', '/docs#api'),
    link('Mainnet Bridge Mode', '/docs#bridge'), link('SDK on GitHub', GITHUB), link('@pq402xyz/sdk on npm', NPM),
    link('pq402-wire on crates.io', CRATE),
  ] },
  { title: 'Network', links: [
    link('Status', '/status'), link('Security Model', '/quantum'), link('Roadmap', '/#roadmap'),
  ] },
];

/** The footer's four columns. */
export const footer: NavGroup[] = [
  { title: 'Developers', links: [
    link('Documentation', '/docs'), link('Transaction Inspector', '/inspector'), link('Agent Discovery', '/llms.txt'), link('Well-Known Spec', '/.well-known/pq402.json'),
    link('npm SDK', NPM), link('MCP Server', MCP_NPM), link('Rust Crate', CRATE),
  ] },
  { title: 'Products', links: [
    link('Checkout Links', '/pay'), link('Agent Sandbox', '/sandbox'), link('Receipt Verifier', '/verify'), link('Solana 3.0 Readiness', '/readiness'), link('Wallet Check', '/check'), link('Agent Sessions', '/agent'),
  ] },
  { title: 'Network', links: [
    link('Live Feed', '/status#feed'), link('Status', '/status'), link('Supported Schemes', '/docs#api'), link('GitHub Releases', `${GITHUB}/releases`), link('Security Model', '/quantum#trust'),
  ] },
  { title: 'Ecosystem', links: [
    link('402 Index', 'https://402index.io'), link('Optional @qavvi/capsules', '/docs#qavvi'), link('Open Source Repo', GITHUB), link('Issue Tracker', `${GITHUB}/issues`),
  ] },
];

/** Shown in the footer's bottom bar. */
export const legal: NavLink[] = [link('Privacy', '/privacy'), link('Terms', '/terms')];

export const pages = {
  pay: { path: '/pay', title: 'Checkout Links', description: 'Sell on Solana with a checkout link. Customers and AI agents pay in SOL or USDC, straight to your wallet, and every payment gets a signed receipt.' },
  payDashboard: { path: '/pay/dashboard', title: 'Dashboard', description: 'Your checkout links, settled payments and webhook deliveries, with accounting exports that include the signed proof of each payment.' },
  agent: { path: '/agent', title: 'Agent Sessions', description: 'Give an AI agent a budget. Set a signed spending limit, or fund a session once and pay for each call with an off-chain voucher. On Solana Edgenet, with test SOL.' },
  sandbox: { path: '/sandbox', title: 'Agent Sandbox', description: 'Watch one program pay another for a tool call over MCP, from the price to the refund. Runs in your browser on Solana Edgenet, with test SOL.' },
  directory: { path: '/directory', title: 'Paid APIs', description: 'Call three APIs that charge by the request over HTTP 402. Pay with test SOL on Solana Edgenet and get each answer with a signed receipt.' },
  check: { path: '/check', title: 'Quantum Risk Score', description: 'Grade any Solana wallet from A to F by its exposed public key and the SOL it holds. Read-only, with no wallet connection.' },
  readiness: { path: '/readiness', title: 'Solana 3.0 Readiness', description: 'Scan a public GitHub repository for code that larger transactions, TransactionV2 and ML-DSA wallets will change. Static heuristic checks, not a security audit.' },
  verify: { path: '/verify', title: 'Receipt Verifier', description: 'Verify the ML-DSA-65 signature on any PQ402 receipt in your browser, online or offline.' },
  wallet: { path: '/wallet', title: 'Test Wallet', description: 'Create a post-quantum Solana wallet in your browser, with an ML-DSA-44 key, a Solana address and test SOL to spend on Edgenet.' },
  inspector: { path: '/inspector', title: 'Transaction Inspector', description: 'Decode a Solana TransactionV2 byte by byte: header, addresses, instructions and ML-DSA-44 signatures.' },
  playground: { path: '/playground', title: 'API Playground', description: 'Build, verify and settle a post-quantum Solana payment through the live PQ402 API, and copy each request as curl.' },
  status: { path: '/status', title: 'Status', description: 'Live PQ402 status: settlement on Mainnet and Edgenet, replay protection and response times.' },
  docs: { path: '/docs', title: 'Documentation', description: 'Add checkout links, API paywalls and agent payments to your product with @pq402xyz/sdk. Quickstarts, API reference and Mainnet Bridge Mode.' },
  quantum: { path: '/quantum', title: 'Security Model', description: 'How Solana is moving to post-quantum signatures, what PQ402 signs today, and who holds the keys in each mode.' },
  privacy: { path: '/privacy', title: 'Privacy', description: 'What pq402.com processes, how long it keeps it and what it never collects.' },
  terms: { path: '/terms', title: 'Terms', description: 'Terms for using pq402.com, the hosted API and the MIT-licensed SDK during the beta.' },
} as const;
export type PageKey = keyof typeof pages;
