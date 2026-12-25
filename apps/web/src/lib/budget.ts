/**
 * Sizes behind the byte-budget bar. All bytes, for one SOL transfer with one or two signers in the TransactionV2 layout.
 * test/budget.test.ts checks them against the SDK. Sources: ../../CLAIMS.md
 */
/** The same with one signer or two: both name three addresses. With one, the third is a recipient who doesn't sign. */
export const MESSAGE_BYTES = 164;

export const schemes = {
  mldsa: { label: 'ML-DSA-44', perSigner: 3734, parts: '1,312 key + 2,420 signature + 2 type bytes' },
  ed25519: { label: 'Ed25519', perSigner: 65, parts: '64 signature + 1 type byte' },
} as const;
export type Scheme = keyof typeof schemes;

export const envelopes = {
  legacy: { label: 'Legacy', bytes: 1232 },
  v1: { label: 'v1', bytes: 4096 },
  v2: { label: 'TransactionV2', bytes: 8192 },
} as const;
export type Envelope = keyof typeof envelopes;

export const SCALE = envelopes.v2.bytes;

export type Signers = 1 | 2;

export function budget(scheme: Scheme, envelope: Envelope, signers: Signers = 2) {
  const { perSigner } = schemes[scheme];
  const signatures = perSigner * signers;
  const total = MESSAGE_BYTES + signatures;
  const limit = envelopes[envelope].bytes;
  return { perSigner, signatures, total, limit, left: limit - total, fits: total <= limit };
}
