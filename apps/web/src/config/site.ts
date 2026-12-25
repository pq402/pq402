/** Brand and site settings. Change the name, domain and links here only. */
export const site = {
  name: 'PQ402',
  domain: 'pq402.com',
  url: 'https://pq402.com',
  title: 'PQ402: quantum-safe transactions for Solana',
  description: 'Quantum-safe Solana wallets and transactions, built for the post-quantum upgrade targeted for February 2027. Live on Edgenet today, with zero Ed25519 signatures.',
  /** True since @pq402xyz/sdk went live on npm. When false, the docs show how to install from source. */
  npmPublished: true as boolean,
} as const;
