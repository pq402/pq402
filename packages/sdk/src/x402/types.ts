import {
  ASSET_SOL,
  HEADER_PAYMENT_REQUIRED,
  HEADER_PAYMENT_RESPONSE,
  HEADER_PAYMENT_SIGNATURE,
  HEADER_PQ402_RECEIPT,
  HEADER_PQ402_TRANSACTION,
  NETWORK_EDGENET_PQ,
  NETWORK_LOCAL_SIM,
  NETWORK_MAINNET_BRIDGE,
  SCHEME_EXACT,
  SCHEME_EXACT_SPLIT,
  X402_VERSION,
} from "../constants.js";
import type { SignedBridgeAuthorization } from "../bridge/authorization.js";
import type { SignedDeliveryReceipt } from "../bridge/receipt.js";

export type Pq402Network = typeof NETWORK_EDGENET_PQ | typeof NETWORK_LOCAL_SIM | typeof NETWORK_MAINNET_BRIDGE;

export interface ResourceInfo {
  url: string;
  description?: string;
  mimeType?: string;
}

export interface PaymentRequirements {
  scheme: string;
  network: Pq402Network | string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra?: Record<string, unknown>;
}

export interface PaymentRequired {
  x402Version: number;
  error?: string;
  resource: ResourceInfo;
  accepts: PaymentRequirements[];
}

export interface EdgenetPaymentPayload {
  mode: typeof NETWORK_EDGENET_PQ | typeof NETWORK_LOCAL_SIM;
  transaction: string;
  payer: string;
  feePayer: string;
}

export interface BridgePaymentPayload {
  mode: typeof NETWORK_MAINNET_BRIDGE;
  /** Signature of the finalized Mainnet transaction, whose memo names the authorization. */
  transaction?: string;
  authorization: SignedBridgeAuthorization;
  /** Base64, and only if the terms say `extra.submit: "server"`: the server checks this transaction and sends it. */
  signedTransaction?: string;
}

export type PaymentPayloadBody = EdgenetPaymentPayload | BridgePaymentPayload;

export interface PaymentPayload {
  x402Version: number;
  resource?: ResourceInfo;
  accepted: PaymentRequirements;
  payload: PaymentPayloadBody;
}

export interface VerifyResult {
  isValid: boolean;
  invalidReason?: string;
  invalidMessage?: string;
  payer?: string;
  extra?: Record<string, unknown>;
}

export interface SettleResult {
  success: boolean;
  errorReason?: string;
  errorMessage?: string;
  payer?: string;
  transaction: string;
  network: string;
  amount?: string;
  receipt?: SignedDeliveryReceipt;
  indexKey?: string;
}

/** The answer of `recoverReceipt`. It has no `success`, so that it can't pass for a new settlement. */
export type RecoverResult =
  | {
      recovered: true;
      receipt: SignedDeliveryReceipt;
      /** False for the receipt that was signed when the payment settled. True if none was saved, and it was signed after asking the chain. */
      reissued: boolean;
      transaction: string;
      network: string;
    }
  | { recovered: false; errorReason: string; errorMessage?: string; transaction: string; network: string };

export interface FacilitatorRequest {
  x402Version: number;
  paymentPayload: PaymentPayload;
  paymentRequirements: PaymentRequirements;
  /**
   * For standard x402 payments, optional: a secret of the seller for this payment. If the answer to `settle` gets lost, the same
   * request with the same `attempt` gets it again, and nobody else does. Never let the buyer see it.
   */
  attempt?: string;
}

export {
  ASSET_SOL,
  HEADER_PAYMENT_REQUIRED,
  HEADER_PAYMENT_RESPONSE,
  HEADER_PAYMENT_SIGNATURE,
  HEADER_PQ402_RECEIPT,
  HEADER_PQ402_TRANSACTION,
  NETWORK_EDGENET_PQ,
  NETWORK_LOCAL_SIM,
  NETWORK_MAINNET_BRIDGE,
  SCHEME_EXACT,
  SCHEME_EXACT_SPLIT,
  X402_VERSION,
};
