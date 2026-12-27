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
    link('Accept payments', '/pay'), link('Payments dashboard', '/pay/dashboard'), link('Quickstart for sellers', '/docs#pay'),
  ] },
  { title: 'Tools', links: [
    link('Agent limits and sessions', '/agent'), link('Agent-to-agent sandbox', '/sandbox'), link('Paid API directory', '/directory'), link('Wallet risk score', '/check'), link('Solana 3.0 readiness', '/readiness'), link('Verify a receipt', '/verify'), link('PQ wallet generator', '/wallet'), link('TxV2 inspector', '/inspector'),
    link('API playground', '/playground'), link('Live transaction demo', '/#demo'),
  ] },
  { title: 'Developers', links: [
    link('Documentation', '/docs'), link('Guide for agents', '/docs#agents'), link('API reference', '/docs#api'),
    link('Bridge Mode guide', '/docs#bridge'), link('SDK on GitHub', GITHUB), link('@pq402xyz/sdk on npm', NPM),
    link('pq402-wire on crates.io', CRATE),
  ] },
  { title: 'Network', links: [
    link('Network status', '/status'), link('Security model', '/quantum'), link('Roadmap', '/#roadmap'),
  ] },
];

/** The footer's four columns. */
export const footer: NavGroup[] = [
  { title: 'Developers', links: [
    link('Documentation', '/docs'), link('Wire Inspector', '/inspector'), link('Agent Discovery', '/llms.txt'), link('Well-Known Spec', '/.well-known/pq402.json'),
    link('npm SDK', NPM), link('MCP Server', MCP_NPM), link('Rust Crate', CRATE),
  ] },
  { title: 'Products', links: [
    link('PQ402 Pay', '/pay'), link('Agent Sandbox', '/sandbox'), link('Receipt Verifier', '/verify'), link('Solana 3.0 Readiness', '/readiness'), link('Wallet Check', '/check'), link('Autonomous Agent', '/agent'),
  ] },
  { title: 'Network', links: [
    link('Live Feed', '/api/v1/feed'), link('Facilitator Status', '/api/v1/status'), link('Supported Schemes', '/api/v1/supported'), link('GitHub Releases', `${GITHUB}/releases`), link('Security & Claims', '/quantum#trust'),
  ] },
  { title: 'Ecosystem', links: [
    link('402 Index', 'https://402index.io'), link('Qavvi Capsules Guard', '/docs#qavvi'), link('Open Source Repo', GITHUB), link('Issue Tracker', `${GITHUB}/issues`),
  ] },
];

/** Shown in the footer's bottom bar. */
export const legal: NavLink[] = [link('Privacy', '/privacy'), link('Terms', '/terms')];

export const pages = {
  pay: { path: '/pay', title: 'Accept payments', description: 'Create a payment link for people and AI agents. The money goes straight to your wallet, with no protocol fee in beta, and every payment gets an ML-DSA-65 signed receipt.' },
  payDashboard: { path: '/pay/dashboard', title: 'Payments dashboard', description: 'Your PQ402 Pay links, settled payments and webhook deliveries, with accounting files that hold the ML-DSA-65 proof of each payment. No sign-up.' },
  agent: { path: '/agent', title: 'Agent limits and sessions', description: 'Sign an ML-DSA-65 spending limit for an AI agent, or open a prepaid session and pay for each call with an off-chain voucher. Real payments on Solana Edgenet, with test SOL.' },
  sandbox: { path: '/sandbox', title: 'Agent-to-agent sandbox', description: 'Run a real paid MCP tool call in your browser: 402 terms, a prepaid session, an ML-DSA-65 voucher and an ML-KEM-768 encrypted result. Solana Edgenet, with test SOL.' },
  directory: { path: '/directory', title: 'Paid API directory', description: 'Three working APIs that charge for each call over HTTP 402. No account and no API key: pay with Edgenet test SOL and get the answer with a signed receipt.' },
  check: { path: '/check', title: 'Quantum risk score', description: 'Get a Solana Mainnet wallet’s quantum risk score, A to F: is its Ed25519 public key exposed, and how much SOL does it hold? Read-only, with no wallet connection.' },
  readiness: { path: '/readiness', title: 'Solana 3.0 Readiness Index', description: 'Static heuristic checks of public GitHub repositories for code that Solana’s larger transactions, TransactionV2 and ML-DSA-44 wallets will break. Scan yours. Not a security audit.' },
  verify: { path: '/verify', title: 'Verify a receipt', description: 'Check a PQ402 receipt’s ML-DSA-65 signature in your browser, even offline. Paste the receipt, upload it, or open its link.' },
  wallet: { path: '/wallet', title: 'PQ wallet generator', description: 'Generate a quantum-safe Solana wallet in your browser: an ML-DSA-44 key, its address, and Edgenet test SOL to try it with.' },
  inspector: { path: '/inspector', title: 'TxV2 inspector', description: 'Decode a Solana TransactionV2 (0x82) byte by byte: header, addresses, instructions and ML-DSA-44 signatures.' },
  playground: { path: '/playground', title: 'API playground', description: 'Build, verify and settle a quantum-safe Solana transaction through the live PQ402 API, and copy each request as curl.' },
  status: { path: '/status', title: 'Network status', description: 'Live PQ402 status: Edgenet version, facilitator balance, replay protection and response times.' },
  docs: { path: '/docs', title: 'Documentation', description: 'Build quantum-safe Solana wallets, transactions and payments with @pq402xyz/sdk: copy-paste code, API reference and Bridge Mode.' },
  quantum: { path: '/quantum', title: 'Quantum-safe Solana', description: 'Why Ed25519 breaks under a quantum computer, how SIMD-0759 and TransactionV2 respond, and what PQ402 does and does not protect.' },
  privacy: { path: '/privacy', title: 'Privacy', description: 'What pq402.com handles and what it doesn’t: no accounts, no tracking and no database of the wallets you check.' },
  terms: { path: '/terms', title: 'Terms', description: 'Terms for pq402.com: beta software, an MIT-licensed SDK, no warranty and no financial advice.' },
} as const;
export type PageKey = keyof typeof pages;
