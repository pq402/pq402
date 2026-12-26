/** Every page and link in the navigation, menu, footer and sitemap comes from here. */
export type NavLink = { label: string; href: string };
const link = (label: string, href: string): NavLink => ({ label, href });

export const X = 'https://x.com/pq402dev';
export const GITHUB = 'https://github.com/pq402/pq402';
export const NPM = 'https://www.npmjs.com/package/@pq402xyz/sdk';
export const MCP_NPM = 'https://www.npmjs.com/package/@pq402xyz/mcp';
export const CRATE = 'https://crates.io/crates/pq402-wire';
export const EMAIL = 'dev@pq402.com';

export const groups: { title: string; links: NavLink[] }[] = [
  { title: 'Tools', links: [
    link('Agent spending limits', '/agent'), link('Paid API directory', '/directory'), link('Wallet risk score', '/check'), link('Verify a receipt', '/verify'), link('PQ wallet generator', '/wallet'), link('TxV2 inspector', '/inspector'),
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

/** Shown in the footer's bottom bar. */
export const legal: NavLink[] = [link('Privacy', '/privacy'), link('Terms', '/terms')];

export const pages = {
  agent: { path: '/agent', title: 'Agent spending limits', description: 'Sign an ML-DSA-65 spending limit for an AI agent, then watch the facilitator settle a payment inside it and refuse one above it. Real payments on Solana Edgenet, with test SOL.' },
  directory: { path: '/directory', title: 'Paid API directory', description: 'Three working APIs that charge for each call over HTTP 402. No account and no API key: pay with Edgenet test SOL and get the answer with a signed receipt.' },
  check: { path: '/check', title: 'Quantum risk score', description: 'Get a Solana Mainnet wallet’s quantum risk score, A to F: is its Ed25519 public key exposed, and how much SOL does it hold? Read-only, with no wallet connection.' },
  verify: { path: '/verify', title: 'Verify a receipt', description: 'Check a PQ402 receipt’s ML-DSA-65 signature in your browser, even offline. You can also look up its transaction on Edgenet.' },
  wallet: { path: '/wallet', title: 'PQ wallet generator', description: 'Generate a quantum-safe Solana wallet in your browser: an ML-DSA-44 key, its address, and Edgenet test SOL to try it with.' },
  inspector: { path: '/inspector', title: 'TxV2 inspector', description: 'Decode a Solana TransactionV2 (0x82) byte by byte: header, addresses, instructions and ML-DSA-44 signatures.' },
  playground: { path: '/playground', title: 'API playground', description: 'Build, verify and settle a quantum-safe Solana transaction through the live PQ402 API, and copy each request as curl.' },
  status: { path: '/status', title: 'Network status', description: 'Live PQ402 status: Edgenet version, facilitator balance, replay protection and response times.' },
  docs: { path: '/docs', title: 'Documentation', description: 'Build quantum-safe Solana wallets, transactions and payments with @pq402xyz/sdk: quickstart, API reference, use cases and Bridge Mode.' },
  quantum: { path: '/quantum', title: 'Quantum-safe Solana', description: 'Why Ed25519 breaks under a quantum computer, how SIMD-0759 and TransactionV2 respond, and what PQ402 does and does not protect.' },
  privacy: { path: '/privacy', title: 'Privacy', description: 'What pq402.com handles and what it doesn’t: no accounts, no tracking and no database of the wallets you check.' },
  terms: { path: '/terms', title: 'Terms', description: 'Terms for pq402.com: beta software, an MIT-licensed SDK, no warranty and no financial advice.' },
} as const;
export type PageKey = keyof typeof pages;
