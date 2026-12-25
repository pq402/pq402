/** Checked on 25 December 2026. Sources for every cell: CLAIMS.md. Recheck before changing the date. */
export type Cell = { mark: 'yes' | 'no' | 'unknown'; text: string };
const yes = (text: string): Cell => ({ mark: 'yes', text });
const no = (text: string): Cell => ({ mark: 'no', text });
const unknown: Cell = { mark: 'unknown', text: 'Not documented' };

export const comparison = {
  eyebrow: 'Compared',
  title: 'PQ402 and standard x402 on Solana',
  body: 'Standard x402 is the practical choice for Mainnet payments today. PQ402 is for testing post-quantum payments now, before Mainnet supports them.',
  products: [
    { name: 'PQ402', href: 'https://pq402.com/docs' },
    { name: '@x402/svm', href: 'https://www.npmjs.com/package/@x402/svm' },
    { name: 'Coinbase CDP', href: 'https://docs.cdp.coinbase.com/x402/welcome' },
    { name: 'PayAI', href: 'https://docs.payai.network/x402/introduction' },
    { name: 'Dexter', href: 'https://dexter.cash/facilitator' },
  ],
  rows: [
    { name: 'TransactionV2 (0x82)', cells: [yes('On Edgenet'), no('Versions 0 and 1'), unknown, no('Versions 0 and 1'), unknown] },
    { name: 'Two ML-DSA-44 signers', cells: [yes('On Edgenet'), no('Ed25519'), unknown, no('Ed25519'), unknown] },
    { name: 'ML-DSA-65 receipts for Mainnet payments', cells: [yes('Bridge Mode. The transfer uses Ed25519'), no('None in the package'), unknown, unknown, unknown] },
    { name: 'Its own Rust crate', cells: [yes('pq402-wire'), no('TypeScript package'), unknown, unknown, unknown] },
    { name: 'MCP for AI agents', cells: [yes('@pq402xyz/mcp, Edgenet only'), yes('With @x402/mcp'), yes('With @x402/mcp'), yes('Hosted server'), yes('OpenDexter')] },
    { name: 'Starts without an API key', cells: [yes('No account'), yes('It’s a library'), no('Needs a CDP key'), yes('1,000 free credits'), yes('No account')] },
    { name: 'Works with standard x402 clients on Mainnet', cells: [no('Needs the PQ402 SDK'), yes('Yes'), yes('Yes'), yes('Yes'), yes('Yes')] },
  ] satisfies { name: string; cells: Cell[] }[],
  note: 'From public documentation, package code and live endpoints, checked on 25 December 2026. “Not documented” means we found no mention of it, not that it’s missing. PQ402 isn’t affiliated with these projects.',
  more: { label: 'Who holds the keys, and who sees what', href: '/quantum#trust' },
};

/** Who holds keys and who sees what, on /quantum. */
export const trust = {
  columns: ['Mode', 'Who holds private keys', 'What PQ402 sees', 'What anyone can check'],
  rows: [
    { name: 'Edgenet payments', detail: 'Native TransactionV2', cells: [
      'You or your agent. Your wallet signs on your own device or server.',
      'The signed transaction, the price and, if it’s sent, the URL being paid for.',
      'The transaction on Edgenet by its BLAKE3 ID, until Edgenet resets. The ML-DSA-65 receipt, offline.',
    ] },
    { name: 'Mainnet Bridge Mode', detail: 'Ed25519 transfer, ML-DSA-65 proof', cells: [
      'You or your agent, for both the Mainnet wallet and the ML-DSA-65 authorization key.',
      'The authorization: price, seller, URL and expiry. The transfer, which is public anyway.',
      'The finalized transfer on Mainnet, and the memo that names the authorization. The receipt, offline.',
    ] },
    { name: 'Hosted facilitator API', detail: 'pq402.com/api/v1', cells: [
      'You hold yours. PQ402 holds only its own two: one pays Edgenet fees, one signs receipts.',
      'What each request contains, and its IP address, which is used for rate limits.',
      'Its published public keys, its receipts and the open-source code. Not which code the server runs.',
    ] },
    { name: 'Local command', detail: 'pq402 dev', cells: [
      'You. Its keys stay on your computer.',
      'Nothing. It runs on localhost, with no internet connection.',
      'The code and the signatures. Its ledger is simulated, so nothing is on a blockchain.',
    ] },
  ],
  note: 'PQ402 never asks for your seed or private key. The wallet generator and the demo make their keys in your browser.',
};
