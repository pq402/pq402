/**
 * The paid APIs on /directory. The routes, the page, its code samples and discovery all read this list,
 * so a price or a path can't differ between them. No server code here: the page imports it.
 */
export type PaidInput = {
  /** The JSON field, next to `paymentPayload` in the request body. */
  field: string;
  required: boolean;
  maxChars: number;
  description: string;
};
export type PaidEndpoint = {
  id: 'quantum-audit' | 'txv2-inspect' | 'solana-snapshot';
  name: string;
  method: 'POST';
  /** From the site's root. */
  path: `/api/v1/paid/${string}`;
  lamports: string;
  description: string;
  input: PaidInput | null;
};

export const quantumAudit = {
  id: 'quantum-audit',
  name: 'Quantum exposure audit',
  method: 'POST',
  path: '/api/v1/paid/quantum-audit',
  lamports: '2000000',
  description: 'Whether a Mainnet address’s Ed25519 public key is exposed, with its SOL balance, transaction count, first and last activity, and a readiness checklist.',
  input: { field: 'address', required: true, maxChars: 100, description: 'Any Solana Mainnet address, in base58.' },
} as const satisfies PaidEndpoint;

export const txv2Inspect = {
  id: 'txv2-inspect',
  name: 'TransactionV2 inspector',
  method: 'POST',
  path: '/api/v1/paid/txv2-inspect',
  lamports: '1000000',
  description: 'The size of every field in a TransactionV2, the room left under the size limit, a check of each ML-DSA-44 signature, and the BLAKE3 transaction ID.',
  input: { field: 'transaction', required: false, maxChars: 40_000, description: 'A signed TransactionV2 in base64 or hex. Leave it out to inspect the latest PQ402 settlement on Edgenet.' },
} as const satisfies PaidEndpoint;

export const solanaSnapshot = {
  id: 'solana-snapshot',
  name: 'Solana snapshot',
  method: 'POST',
  path: '/api/v1/paid/solana-snapshot',
  lamports: '1000000',
  description: 'Mainnet’s current slot, epoch progress and recent priority fees, with the health of the test network. No RPC key needed.',
  input: null,
} as const satisfies PaidEndpoint;

export const paidEndpoints: readonly PaidEndpoint[] = [quantumAudit, txv2Inspect, solanaSnapshot];

/** Exact at any size: 2000000 is "0.002". */
export function formatSol(lamports: string | bigint): string {
  const text = String(lamports).padStart(10, '0');
  return `${text.slice(0, -9)}.${text.slice(-9)}`.replace(/\.?0+$/, '');
}
