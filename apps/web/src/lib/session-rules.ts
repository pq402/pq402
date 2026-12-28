/** What PQ402's agent sessions offer and cost. No SDK import, so the page can use this without loading the cryptography. */
export const SESSION_LIMITS = {
  /** Lamports. The minimum is just above what Solana needs to keep a new account, and the maximum is what the SDK pays by default. */
  minCap: 1_000_000, maxCap: 10_000_000,
  minLifetimeSeconds: 60, maxLifetimeSeconds: 3600,
  /** An expired session makes no more calls, but its balance can still be claimed for this long. */
  refundWindowSeconds: 7 * 24 * 60 * 60,
  /** What a refund costs in network fees. PQ402 pays the fee, and doesn't pay one to send back less than that. */
  minRefund: 5_000,
} as const;

/** Lamports for one call. */
export const SESSION_ENDPOINTS = {
  'edgenet/slot': { lamports: 10_000, about: 'The test network’s current slot, block height and epoch, with the time they were read.' },
  'txv2/size': { lamports: 10_000, about: 'The exact size and network fee of a TransactionV2 with ML-DSA-44 signers, before you build it.' },
  'mldsa44/address': { lamports: 20_000, about: 'The Solana address and bump that belong to an ML-DSA-44 public key.' },
} as const;
export type SessionEndpoint = keyof typeof SESSION_ENDPOINTS;
export const isSessionEndpoint = (value: unknown): value is SessionEndpoint => typeof value === 'string' && Object.hasOwn(SESSION_ENDPOINTS, value);
