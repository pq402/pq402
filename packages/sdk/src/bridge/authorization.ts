import { base64ToBytes, bytesToBase64 } from "../bytes.js";
import { BRIDGE_AUTH_DOMAIN, BRIDGE_CONTEXT, NETWORK_MAINNET_BRIDGE } from "../constants.js";
import {
  signMlDsa65,
  verifyMlDsa65,
  type MlDsaKeypair,
} from "../crypto/mldsa.js";
import { isDigest } from "../checkout/order.js";
import { isSplitOf } from "../checkout/splits.js";
import type { SplitPayment } from "../checkout/types.js";
import { isQavviVerdict, type QavviVerdict } from "../qavvi/verdict.js";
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
  /** What that review said. Needs `qavviCapsuleReview` and `transactionDigest`. Absent without a review. */
  qavviVerdict?: QavviVerdict;
  /** Everyone who is paid, if there are several. `payTo` is then the first of them and `amount` is the total. */
  splits?: SplitPayment[];
  /** Digest of the checkout order that this pays for. See `orderDigest`. Absent without one. */
  order?: string;
  /**
   * Fixes every byte of the Mainnet transaction's message, as 64 lowercase hex characters. See `digestBridgeTransaction`.
   * Whoever submits or accepts the transaction then refuses any other one. Absent if the payment doesn't bind it.
   */
  transactionDigest?: string;
}

/** The format of the optional fields only. Whether a review, an order or a transaction with this digest exists isn't checked here. */
function optionalProblem({ qavviCapsuleReview, qavviVerdict, order, transactionDigest, splits, amount, payTo }: Omit<BridgeAuthorizationFields, "network" | "payerPublicKey">): string | null {
  if (qavviCapsuleReview !== undefined && !isDigest(qavviCapsuleReview)) return "qavviCapsuleReview must be 64 lowercase hex characters";
  if (order !== undefined && !isDigest(order)) return "order must be 64 lowercase hex characters";
  if (transactionDigest !== undefined && !isDigest(transactionDigest)) return "transactionDigest must be 64 lowercase hex characters";
  if (qavviVerdict !== undefined && !(isQavviVerdict(qavviVerdict) && qavviCapsuleReview !== undefined && qavviVerdict.txDigest === transactionDigest)) {
    return "qavviVerdict must have its four fields, and go with qavviCapsuleReview and the same transactionDigest";
  }
  if (splits !== undefined && !(isSplitOf(splits, amount) && splits[0]!.payTo === payTo)) return "splits must divide the amount, with payTo first";
  return null;
}

/** In milliseconds, or NaN. Date.parse alone reads a time without a zone in the server's own, and February 30 as March 2. */
const expiryOf = (text: string): number =>
  /^\d{4}-\d\d-\d\d[T ][\d:.]+(Z|[+-]\d\d:?\d\d)$/i.test(text) && new Date(text.slice(0, 10)).getUTCDate() === Number(text.slice(8, 10)) ? Date.parse(text) : NaN;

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
  const problem = optionalProblem(fields);
  if (problem) throw new Error(problem);
  if (typeof fields.amount !== "string" || typeof fields.resource !== "string") throw new Error("amount and resource must be strings");
  if (Number.isNaN(expiryOf(fields.expiresAt))) throw new Error("expiresAt must be a real date and time with a zone");
  const { qavviCapsuleReview, qavviVerdict, splits, order, transactionDigest } = fields;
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
    ...(qavviVerdict !== undefined && { qavviVerdict: { ...qavviVerdict } }),
    ...(splits !== undefined && { splits: splits.map((item) => ({ ...item })) }),
    ...(order !== undefined && { order }),
    ...(transactionDigest !== undefined && { transactionDigest }),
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

/**
 * `at` is the moment by which it mustn't have expired, in milliseconds. The default is now, and then `expiresAt` needs a real
 * date and a zone. With `at`, the transfer may have been sent, so whatever Date.parse reads counts.
 */
export function verifyBridgeAuthorization(
  auth: SignedBridgeAuthorization,
  { at }: { at?: number } = {},
): { valid: boolean; reason?: string } {
  try {
    if (auth.fields.network !== NETWORK_MAINNET_BRIDGE) {
      return { valid: false, reason: "network_mismatch" };
    }
    if (auth.publicKey !== auth.fields.payerPublicKey) {
      return { valid: false, reason: "payer_key_mismatch" };
    }
    if (optionalProblem(auth.fields)) return { valid: false, reason: "invalid_authorization" };
    const { expiresAt } = auth.fields;
    if (!(at === undefined ? expiryOf(expiresAt) > Date.now() : Date.parse(expiresAt) > at)) {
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
