/** What a delegation certificate says and may say. No SDK import, so the page can use this without loading the cryptography. */
export const CERTIFICATE_TYPE = 'PQ402 Delegation Certificate';
export const CERTIFICATE_VERSION = 1;
export const AGENT_POLICY_PATH = '/api/v1/agent-policy/execute';

export const LAMPORTS = 1_000_000_000;
/** In lamports. The same limits apply on the page and on the server. */
export const RANGES = {
  maxPerRequest: { min: 1_000_000, max: 100_000_000 },
  sessionCap: { min: 10_000_000, max: 250_000_000 },
} as const;
/** The highest price `execute` quotes, above every limit a certificate can set. */
export const MAX_AMOUNT = LAMPORTS;
export const MAX_LIFETIME_MS = 24 * 60 * 60 * 1000;
/** How far ahead of the server's clock `issuedAt` may be. */
export const CLOCK_SKEW_MS = 60_000;

/**
 * Sorted, as a certificate's scope must be. `lamports` is a fixed price that the server insists on. The endpoints without
 * one sell for the amount the buyer names, so that a limit can be tested. All of them are paid in test SOL.
 */
export const ENDPOINTS = {
  'edgenet/blockhash': { label: 'Blockhash', about: 'A fresh blockhash, how long it lasts and what two ML-DSA-44 signatures cost.' },
  'edgenet/epoch': { label: 'Epoch', about: 'The current slot, block height and epoch progress.' },
  'edgenet/performance': { label: 'Performance', about: 'Transactions and slot times over the last five samples.' },
  'mainnet/quantum-audit': { label: 'Wallet audit', about: 'Whether a Mainnet address’s public key is exposed, with its balance and activity.', lamports: 2_000_000 },
  'mainnet/snapshot': { label: 'Solana snapshot', about: 'Mainnet’s slot, epoch progress and recent priority fees, with the health of the test network.', lamports: 1_000_000 },
} as const satisfies Record<string, { label: string; about: string; lamports?: number }>;
export type Endpoint = keyof typeof ENDPOINTS;
export const isEndpoint = (value: unknown): value is Endpoint => typeof value === 'string' && Object.hasOwn(ENDPOINTS, value);
/** Null when the buyer names the amount. */
export const fixedPrice = (endpoint: Endpoint): number | null => (ENDPOINTS[endpoint] as { lamports?: number }).lamports ?? null;
/** Only the audit takes an input. */
export type EndpointInput = { address?: string };

export interface CertificateFields {
  type: typeof CERTIFICATE_TYPE;
  version: typeof CERTIFICATE_VERSION;
  network: 'solana-edgenet-pq';
  /** ML-DSA-65, base64. */
  ownerPublicKey: string;
  /** ML-DSA-44, base64. */
  agentPublicKey: string;
  agentAddress: string;
  /** Lamports. */
  maxPerRequest: string;
  sessionCap: string;
  scope: Endpoint[];
  issuedAt: string;
  expiresAt: string;
  /** 16 random bytes in hex, so two certificates with the same limits have separate budgets. */
  nonce: string;
}
export interface Certificate {
  fields: CertificateFields;
  /** The owner's ML-DSA-65 signature over the fields, base64. */
  signature: string;
  /** BLAKE3 of the signed bytes. The session budget is counted under it. */
  id: string;
}

/** Every check, in the order the server makes them. It stops at the first that fails. */
export const CHECKS = {
  certificate: 'Certificate is well formed',
  owner_signature: 'Owner’s ML-DSA-65 signature',
  payment: 'Payment is signed and intact',
  agent: 'Paid by the certified agent',
  validity: 'Not expired',
  scope: 'API is allowed',
  amount: 'Transfer matches the price',
  per_request: 'Within the limit per payment',
  replay: 'Payment is new',
  session_cap: 'Within the total budget',
} as const;
export type CheckId = keyof typeof CHECKS;
export type PolicyCheck = { id: CheckId; outcome: 'pass' | 'fail' | 'not_run'; detail?: string };
export type PolicyCode =
  | 'certificate_invalid' | 'owner_signature_invalid' | 'certificate_not_yet_valid' | 'certificate_expired' | 'endpoint_out_of_scope'
  | 'payment_invalid' | 'agent_mismatch' | 'amount_mismatch' | 'over_max_per_request' | 'payment_already_used' | 'session_cap_reached';
/** Lamports as strings. `spent` includes payments that are still settling or whose outcome is unknown. */
export type Session = { cap: string; spent: string; remaining: string };

/** Lamports as SOL, exactly. */
export function formatSol(lamports: bigint | number | string): string {
  const digits = BigInt(lamports).toString().padStart(10, '0');
  return `${digits.slice(0, -9)}.${digits.slice(-9).replace(/0{1,6}$/, '')}`;
}
