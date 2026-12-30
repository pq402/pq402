/** Brand and site settings. Change the name, domain and links here only. */
export const site = {
  name: 'PQ402',
  domain: 'pq402.com',
  url: 'https://pq402.com',
  title: 'PQ402: post-quantum payments on Solana',
  description: 'Give an AI agent a task and a limit. It pays for APIs on Solana and brings back a signed post-quantum receipt for every PQ402 payment.',
  /** True since @pq402xyz/sdk went live on npm. When false, the docs show how to install from source. */
  npmPublished: true as boolean,
} as const;
