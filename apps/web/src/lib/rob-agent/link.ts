import type { Cluster } from './types';

/** Where to read a transaction. A local chain isn't in any public explorer, so the page shows what the node returns. */
export const transactionLink = (signature: string, cluster: Cluster) => (cluster === 'devnet' ? `https://explorer.solana.com/tx/${signature}?cluster=devnet` : `/rob/tx/${signature}`);
