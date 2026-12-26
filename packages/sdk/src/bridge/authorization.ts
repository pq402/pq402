import { base64ToBytes, bytesToBase64 } from "../bytes.js";
import { BRIDGE_AUTH_DOMAIN, BRIDGE_CONTEXT, NETWORK_MAINNET_BRIDGE } from "../constants.js";
import {
  signMlDsa65,
  verifyMlDsa65,
  type MlDsaKeypair,
} from "../crypto/mldsa.js";
import { canonicalBytes, canonicalHashHex } from "./canonical.js";

export interface BridgeAuthorizationFields {
  network: typeof NETWORK_MAINNET_BRIDGE;
  payerPublicKey: string;
  payTo: string;
  amount: string;
  asset: string;
  resource: string;
  nonce: string;
  expiresAt: string;
  /** Digest of an optional `@qavvi/capsules` review, as 64 lowercase hex characters. Absent without one. */
  qavviCapsuleReview?: string;
}

/** Checks the format only. Whether a review with this digest exists is between the payer and whoever they show it to. */
export function isReviewDigest(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

export interface SignedBridgeAuthorization {
  fields: BridgeAuthorizationFields;
  signature: string;
  publicKey: string;
  hash: string;
}

export function bridgeAuthorizationBytes(fields: BridgeAuthorizationFields): Uint8Array {
  return canonicalBytes(BRIDGE_AUTH_DOMAIN, fields);
}

export function signBridgeAuthorization(
  fields: Omit<BridgeAuthorizationFields, "network" | "payerPublicKey"> & {
    network?: typeof NETWORK_MAINNET_BRIDGE;
  },
  keypair: MlDsaKeypair,
  options?: { deterministic?: boolean },
): SignedBridgeAuthorization {
  const { qavviCapsuleReview } = fields;
  if (qavviCapsuleReview !== undefined && !isReviewDigest(qavviCapsuleReview)) {
    throw new Error("qavviCapsuleReview must be 64 lowercase hex characters");
  }
  const complete: BridgeAuthorizationFields = {
    network: NETWORK_MAINNET_BRIDGE,
    payerPublicKey: bytesToBase64(keypair.publicKey),
    payTo: fields.payTo,
    amount: fields.amount,
    asset: fields.asset,
    resource: fields.resource,
    nonce: fields.nonce,
    expiresAt: fields.expiresAt,
    ...(qavviCapsuleReview !== undefined && { qavviCapsuleReview }),
  };
  const message = bridgeAuthorizationBytes(complete);
  const signature = signMlDsa65(message, keypair.secretKey, {
    context: BRIDGE_CONTEXT,
    deterministic: options?.deterministic,
  });
  return {
    fields: complete,
    signature: bytesToBase64(signature),
    publicKey: bytesToBase64(keypair.publicKey),
    hash: canonicalHashHex(BRIDGE_AUTH_DOMAIN, complete),
  };
}

/** `at` is the moment by which it mustn't have expired, in milliseconds. The default is now. */
export function verifyBridgeAuthorization(
  auth: SignedBridgeAuthorization,
  { at = Date.now() }: { at?: number } = {},
): { valid: boolean; reason?: string } {
  try {
    if (auth.fields.network !== NETWORK_MAINNET_BRIDGE) {
      return { valid: false, reason: "network_mismatch" };
    }
    if (auth.publicKey !== auth.fields.payerPublicKey) {
      return { valid: false, reason: "payer_key_mismatch" };
    }
    const review: unknown = auth.fields.qavviCapsuleReview;
    if (review !== undefined && !isReviewDigest(review)) return { valid: false, reason: "invalid_authorization" };
    const expires = Date.parse(auth.fields.expiresAt);
    if (!Number.isFinite(expires) || expires <= at) {
      return { valid: false, reason: "authorization_expired" };
    }
    const publicKey = base64ToBytes(auth.publicKey);
    const signature = base64ToBytes(auth.signature);
    const message = bridgeAuthorizationBytes(auth.fields);
    const ok = verifyMlDsa65(signature, message, publicKey, { context: BRIDGE_CONTEXT });
    if (!ok) return { valid: false, reason: "invalid_signature" };
    const hash = canonicalHashHex(BRIDGE_AUTH_DOMAIN, auth.fields);
    if (hash !== auth.hash) return { valid: false, reason: "hash_mismatch" };
    return { valid: true };
  } catch {
    return { valid: false, reason: "invalid_authorization" };
  }
}
