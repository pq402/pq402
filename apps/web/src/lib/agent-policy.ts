import {
  base58Encode, base64ToBytes, blake3Hash, bytesToBase64, bytesToHex, canonicalJson, concatBytes, findTypedSignerAddress, generateMlDsa65Keypair,
  ML_DSA44_PUBLIC_KEY_LEN, ML_DSA65_PUBLIC_KEY_LEN, ML_DSA65_SIGNATURE_LEN, NETWORK_EDGENET_PQ, randomBytes, signMlDsa65, utf8ToBytes, verifyMlDsa65,
  type TxV2Signer,
} from '@pq402xyz/sdk';
import {
  CERTIFICATE_TYPE, CERTIFICATE_VERSION, CLOCK_SKEW_MS, isEndpoint, MAX_LIFETIME_MS, RANGES,
  type Certificate, type CertificateFields, type Endpoint,
} from './agent-policy-rules';
import type { Signed } from './agent-chat-rules';

/** Both keep a signature made for a certificate from being valid for anything else, and the reverse. */
const DOMAIN = 'pq402-agent-delegation-v1';
export const CERTIFICATE_CONTEXT = utf8ToBytes('pq402-agent-delegation');

export const certificateBytes = (fields: CertificateFields) => concatBytes(utf8ToBytes(DOMAIN), Uint8Array.of(0), utf8ToBytes(canonicalJson(fields)));
export const certificateId = (fields: CertificateFields) => bytesToHex(blake3Hash(certificateBytes(fields)));

export interface Limits { maxPerRequest: number; sessionCap: number; lifetimeMs: number; scope: readonly Endpoint[] }

type AgentKey = Pick<TxV2Signer, 'publicKey' | 'address'>;
export const issueCertificate = (agent: AgentKey, limits: Limits, now?: number): Certificate => issueBudget(agent, limits, now).certificate;

/** Makes an ML-DSA-65 owner key, signs one certificate with it and erases it. The secret key is never returned. `signed` is the same signature, for the visitor to check. */
export function issueBudget(agent: AgentKey, limits: Limits, now = Date.now()): { certificate: Certificate; signed: Signed } {
  const owner = generateMlDsa65Keypair();
  try {
    const fields: CertificateFields = {
      type: CERTIFICATE_TYPE, version: CERTIFICATE_VERSION, network: NETWORK_EDGENET_PQ,
      ownerPublicKey: bytesToBase64(owner.publicKey), agentPublicKey: bytesToBase64(agent.publicKey), agentAddress: base58Encode(agent.address),
      maxPerRequest: String(limits.maxPerRequest), sessionCap: String(limits.sessionCap), scope: [...limits.scope].sort(),
      issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + limits.lifetimeMs).toISOString(), nonce: bytesToHex(randomBytes(16)),
    };
    const message = certificateBytes(fields);
    const started = performance.now();
    const bytes = signMlDsa65(message, owner.secretKey, { context: CERTIFICATE_CONTEXT });
    const signMs = performance.now() - started;
    const signature = bytesToBase64(bytes);
    return {
      certificate: { fields, signature, id: certificateId(fields) },
      signed: { step: 'budget', scheme: 'ML-DSA-65', message: bytesToBase64(message), publicKey: fields.ownerPublicKey, signature, signMs },
    };
  } finally { owner.secretKey.fill(0); }
}

export const signCertificate = (fields: CertificateFields, ownerSecretKey: Uint8Array): Certificate => ({
  fields, signature: bytesToBase64(signMlDsa65(certificateBytes(fields), ownerSecretKey, { context: CERTIFICATE_CONTEXT })), id: certificateId(fields),
});

/** Call this only with a certificate that `readCertificate` accepted. */
export const isOwnerSignatureValid = ({ fields, signature }: Certificate) =>
  verifyMlDsa65(base64ToBytes(signature), certificateBytes(fields), base64ToBytes(fields.ownerPublicKey), { context: CERTIFICATE_CONTEXT });

const FIELDS = ['type', 'version', 'network', 'ownerPublicKey', 'agentPublicKey', 'agentAddress', 'maxPerRequest', 'sessionCap', 'scope', 'issuedAt', 'expiresAt', 'nonce'];
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const hasExactly = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

function isBase64Of(value: unknown, length: number): value is string {
  if (typeof value !== 'string' || value.length !== Math.ceil(length / 3) * 4) return false;
  try { return bytesToBase64(base64ToBytes(value)) === value; } catch { return false; }
}
function isLamports(value: unknown, { min, max }: { min: number; max: number }): value is string {
  return typeof value === 'string' && /^[1-9][0-9]{0,11}$/.test(value) && Number(value) >= min && Number(value) <= max;
}
function isTime(value: unknown): value is string {
  if (typeof value !== 'string' || value.length !== 24) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

/**
 * Takes untrusted JSON. Every value has one accepted form, so one certificate can't be written two ways.
 * Doesn't check the signature or the clock.
 */
export function readCertificate(value: unknown): { certificate: Certificate } | { problem: string } {
  const wrong = (problem: string) => ({ problem });
  if (!isObject(value) || !hasExactly(value, ['fields', 'signature', 'id'])) return wrong('It needs exactly fields, signature and id.');
  const { fields, signature, id } = value;
  if (!isObject(fields) || !hasExactly(fields, FIELDS)) return wrong('A field is missing or unknown.');
  if (fields.type !== CERTIFICATE_TYPE || fields.version !== CERTIFICATE_VERSION) return wrong('The type or version is not supported.');
  if (fields.network !== NETWORK_EDGENET_PQ) return wrong('The network is not supported.');
  if (!isBase64Of(fields.ownerPublicKey, ML_DSA65_PUBLIC_KEY_LEN)) return wrong('ownerPublicKey is not an ML-DSA-65 key in base64.');
  if (!isBase64Of(fields.agentPublicKey, ML_DSA44_PUBLIC_KEY_LEN)) return wrong('agentPublicKey is not an ML-DSA-44 key in base64.');
  if (fields.agentAddress !== base58Encode(findTypedSignerAddress(base64ToBytes(fields.agentPublicKey)).address)) return wrong('agentAddress does not belong to agentPublicKey.');
  if (!isLamports(fields.maxPerRequest, RANGES.maxPerRequest)) return wrong('maxPerRequest is out of range.');
  if (!isLamports(fields.sessionCap, RANGES.sessionCap)) return wrong('sessionCap is out of range.');
  if (Number(fields.maxPerRequest) > Number(fields.sessionCap)) return wrong('maxPerRequest is above sessionCap.');
  const { scope } = fields;
  if (!Array.isArray(scope) || !scope.length || !scope.every(isEndpoint) || scope.some((name, i) => i > 0 && name <= scope[i - 1]!)) return wrong('scope must list known endpoints once each, in order.');
  if (!isTime(fields.issuedAt) || !isTime(fields.expiresAt)) return wrong('issuedAt and expiresAt must be UTC times with milliseconds.');
  const lifetime = Date.parse(fields.expiresAt) - Date.parse(fields.issuedAt);
  if (lifetime <= 0 || lifetime > MAX_LIFETIME_MS) return wrong('It must expire within 24 hours of being issued.');
  if (typeof fields.nonce !== 'string' || !/^[0-9a-f]{32}$/.test(fields.nonce)) return wrong('nonce must be 16 bytes in hex.');
  if (!isBase64Of(signature, ML_DSA65_SIGNATURE_LEN)) return wrong('The signature is not an ML-DSA-65 signature in base64.');
  if (id !== certificateId(fields as unknown as CertificateFields)) return wrong('The id is not the hash of the fields.');
  return { certificate: { fields: fields as unknown as CertificateFields, signature, id } };
}

export function validity({ issuedAt, expiresAt }: CertificateFields, now: number): 'valid' | 'not_yet_valid' | 'expired' {
  if (Date.parse(issuedAt) > now + CLOCK_SKEW_MS) return 'not_yet_valid';
  return Date.parse(expiresAt) > now ? 'valid' : 'expired';
}
