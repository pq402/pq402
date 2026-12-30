/** Checked on 25 December 2026. Sources for every cell: CLAIMS.md. Recheck before changing the date. */
export type Cell = { mark: 'yes' | 'no' | 'unknown'; text: string };
const yes = (text: string): Cell => ({ mark: 'yes', text });
const no = (text: string): Cell => ({ mark: 'no', text });

export const comparison = {
  eyebrow: 'PQ402 and x402',
  title: 'What PQ402 adds to x402 on Solana',
  body: 'x402 turned HTTP 402 into a payment standard. PQ402 keeps the same request flow and adds the signatures Solana is moving to.',
  products: [
    { name: 'PQ402', href: 'https://pq402.com/docs' },
    { name: 'Standard x402', href: 'https://www.npmjs.com/package/@x402/svm' },
  ],
  rows: [
    { name: 'Solana transaction format', cells: [yes('TransactionV2 (0x82), not on Mainnet yet'), no('Versions 0 and 1')] },
    { name: 'Transaction signatures', cells: [yes('Two ML-DSA-44 signers, not on Mainnet yet'), no('Ed25519')] },
    { name: 'Receipts for Mainnet payments', cells: [yes('Signed with ML-DSA-65. The transfer uses Ed25519'), yes('Optional extension for signed receipts, with no ML-DSA in its spec')] },
    { name: 'AI agents over MCP', cells: [yes('@pq402xyz/mcp, with test or simulated SOL'), yes('@x402/mcp')] },
    { name: 'Languages', cells: [yes('TypeScript SDK and a Rust crate'), yes('TypeScript, Python and Go')] },
    { name: 'Client', cells: [yes('PQ402 SDK. Standard x402 clients with an ordinary Solana wallet too, if the seller turns on USDC payments. Those use Ed25519, with no ML-DSA authorization or receipt'), yes('Any x402 client')] },
  ] satisfies { name: string; cells: Cell[] }[],
  note: 'Compared with @x402/svm 2.35.0, checked on 25 December 2026, and the x402 offer and receipt extension, checked on 28 December 2026. PQ402 isn’t affiliated with x402.',
  more: { label: 'Read the security model', href: '/quantum#trust' },
};

/** Who holds keys and who sees what, on /quantum. */
export const trust = {
  columns: ['Mode', 'Who holds private keys', 'What PQ402 sees', 'What anyone can verify'],
  rows: [
    { name: 'Test network payments', detail: 'Native TransactionV2', cells: [
      'You or your agent. Your wallet signs on your own device or server.',
      'The signed transaction, the price and the URL being paid for, if the client sends it.',
      'The ML-DSA-65 receipt, offline. The transaction on the test network by its BLAKE3 ID, until that network resets or ends.',
    ] },
    { name: 'Mainnet Bridge Mode', detail: 'Ed25519 transfer, ML-DSA-65 receipt', cells: [
      'You or your agent, for both the Mainnet wallet and the ML-DSA-65 authorization key.',
      'The authorization: price, seller, URL and expiry. The transfer, which is public on Mainnet.',
      'The ML-DSA-65 receipt, offline. The finalized transfer on Mainnet, with the memo that names the authorization.',
    ] },
    { name: 'Hosted facilitator API', detail: 'pq402.com/api/v1', cells: [
      'You hold yours. PQ402 holds two of its own: one pays test network fees, and one signs receipts.',
      'The contents of each request, and its IP address for rate limits.',
      'Its published public keys, its receipts and the open-source code. The build running on the server isn’t attested.',
    ] },
    { name: 'Local command', detail: 'pq402 dev', cells: [
      'You. The keys stay on your computer.',
      'Nothing. Payments stay on localhost.',
      'The open-source code and the signatures. The ledger is simulated.',
    ] },
  ],
  note: 'PQ402 never asks for your seed or private key. The Test Wallet and the live demo create their keys in your browser. Agent Sessions also need a deposit of test SOL, which PQ402 holds until the session closes.',
};
