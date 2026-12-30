import { base58Encode } from "../base58.js";
import { base64ToBytes, trimEndChar } from "../bytes.js";
import { digestBridgeTransaction } from "../bridge/mainnet.js";
import { decodeReceiptKey } from "../bridge/trust.js";
import { verifyDeliveryReceipt, type SignedDeliveryReceipt } from "../bridge/receipt.js";
import { canonicalJson } from "../bridge/canonical.js";
import { signFulfillmentClaim } from "../checkout/claim.js";
import { orderFromTerms } from "../checkout/order.js";
import { paymentRecipients } from "../checkout/splits.js";
import type { CheckoutOrder, UnlockKey } from "../checkout/types.js";
import { NETWORK_EDGENET_PQ, NETWORK_LOCAL_SIM, NETWORK_MAINNET_BRIDGE, PQ402_API_BASE } from "../constants.js";
import { deriveMlDsa44Keypair, randomWalletSeed } from "../crypto/mldsa.js";
import type { FacilitatorStatus } from "../facilitator/core.js";
import { EdgenetRpc } from "../solana/rpc.js";
import { computeTransactionId, type TxV2Signer } from "../solana/txv2.js";
import { decodeHeaderJson } from "../x402/codec.js";
import {
  HEADER_PAYMENT_REQUIRED,
  HEADER_PAYMENT_SIGNATURE,
  HEADER_PQ402_RECEIPT,
  type PaymentPayload,
  type PaymentRequired,
  type PaymentRequirements,
} from "../x402/types.js";
import { follow, PAYMENT_TIMEOUT_MS } from "./in-time.js";
import { agentFromKeypair, assertWithinLimit, createPaymentPayload, readJson, readTerms, selectRequirement, usableOffers, type EdgenetSignRequest } from "./payment.js";
import { isLoopback, isSecureUrl } from "./url.js";

export interface PreparePaymentOptions {
  /** The wallet that pays. Without it, a temporary wallet is funded with test SOL and forgotten. */
  signer?: TxV2Signer;
  /** Refuse a higher price. Defaults to 0.01 SOL. */
  maxLamports?: bigint;
  /**
   * API base of the facilitator to trust. Defaults to PQ402's own. For a `local-sim` payment
   * it defaults to the simulator that asked for it.
   */
  api?: string;
  fetch?: typeof fetch;
  /** Called with the exact Edgenet transaction before it is signed. If it throws, nothing is signed or sent. */
  beforeEdgenetSign?: (request: EdgenetSignRequest) => Promise<void> | void;
  /** For a checkout with instant access. `payCheckout` sets it. An order that delivers to any other key is refused. */
  unlockKey?: UnlockKey;
  /** Called with the address of the temporary wallet and the payment's network, before the wallet is funded. */
  onTemporaryWallet?: (address: string, network: string) => void;
}

/** A signed payment that hasn't been sent. */
export interface PreparedPayment {
  url: string;
  payload: PaymentPayload;
  terms: PaymentRequirements;
  payer: string;
  transaction: string;
  /** The facilitator's own key, not the one the seller claims it has. */
  receiptKey: Uint8Array;
  /** The facilitator that `receiptKey` came from. `recoverReceipt` asks it. The payer chose it, never the seller. */
  api?: string;
  /** Edgenet, for an order with instant access: the wallet's signature that says which order the transaction is for. */
  fulfillmentClaim?: string;
}

export interface PaymentResponse {
  response: Response;
  receipt: SignedDeliveryReceipt | null;
  /** Why the receipt doesn't prove this payment, or null if it does. */
  receiptProblem: string | null;
}

/**
 * Checks the terms of a 402 answer and signs one payment for them. Everything that can refuse
 * a payment happens here, before anything is sent to the seller. Pass the answer to `url` unread.
 * Terms in the body are read up to 64 KB.
 */
export async function preparePayment(
  url: string | URL,
  answer: Response,
  options: PreparePaymentOptions = {},
): Promise<PreparedPayment> {
  return (await prepareWithSigner(url, answer, options)).payment;
}

/** Also returns the wallet, which may be a temporary one that nobody else has. */
export async function prepareWithSigner(
  url: string | URL,
  answer: Response,
  options: PreparePaymentOptions,
): Promise<{ payment: PreparedPayment; signer: TxV2Signer }> {
  const target = new URL(url);
  const fetchImpl = options.fetch ?? fetch;
  if (answer.redirected) throw new Error(`The URL redirects. If you trust the new address, pay it directly: ${answer.url}`);
  if (!isSecureUrl(target)) throw new Error("Payments need https, except on localhost");
  const required = await readTerms(answer);
  const local = isLoopback(target) && usableOffers(required.accepts).some((item) => item.network === NETWORK_LOCAL_SIM);
  const network = local ? NETWORK_LOCAL_SIM : NETWORK_EDGENET_PQ;
  const terms = selectRequirement(required, network);
  if (terms.network !== network) throw new Error(`The server doesn't accept ${network}`);
  assertWithinLimit(terms, options.maxLamports);

  // The seller also sends a receipt key, but a dishonest seller would send its own.
  const { api, status, receiptKey } = await readFacilitator(options.api ?? (local ? `${target.origin}/api/v1` : PQ402_API_BASE), fetchImpl);
  if (status.facilitator?.address !== terms.extra?.feePayer) {
    throw new Error(`The server doesn't use the facilitator at ${api}`);
  }

  const signer = options.signer ?? (await temporaryWallet(api, fetchImpl, (address) => options.onTemporaryWallet?.(address, network)));
  const payload = await createPaymentPayload({
    required,
    requirements: terms,
    keys: { agent: signer },
    rpc: local ? undefined : new EdgenetRpc({ fetch: fetchImpl }),
    fulfillmentKey: options.unlockKey?.fulfillmentKey,
    beforeEdgenetSign: options.beforeEdgenetSign,
  });
  const { transaction } = payload.payload as { transaction: string };
  const payment = {
    url: target.href,
    payload,
    terms,
    payer: base58Encode(signer.address),
    // The ID depends only on the signed message, so it is known before the facilitator co-signs.
    transaction: computeTransactionId(base64ToBytes(transaction)),
    receiptKey,
    api,
  };
  return { payment: claimed(payment, signer), signer };
}

/** What the facilitator that the payer trusts says about itself. */
export async function readFacilitator(base: string, fetchImpl: typeof fetch) {
  const api = trimEndChar(base, "/");
  if (!isSecureUrl(new URL(api))) throw new Error("The facilitator needs https, except on localhost");
  const status = (await callJson(fetchImpl, `${api}/status`)).body as Partial<FacilitatorStatus> & { replayProtection?: { ready?: boolean } };
  const receiptKey = decodeReceiptKey(status.receiptPublicKey);
  if (!receiptKey) throw new Error(`${api}/status has no receipt key`);
  return { api, status, receiptKey };
}

/** Signs which order the payment is for, if that order has instant access. */
export function claimed(payment: PreparedPayment, { secretKey }: TxV2Signer): PreparedPayment {
  const { order, orderDigest } = (payment.terms.extra ?? {}) as { order?: CheckoutOrder; orderDigest?: string };
  if (order?.fulfillmentKey === undefined) return payment;
  return { ...payment, fulfillmentClaim: signFulfillmentClaim({ orderDigest: orderDigest!, transaction: payment.transaction }, secretKey!) };
}

/**
 * Sends a prepared payment once and checks the receipt. If this throws, or `receiptProblem` is
 * set, the payment may still have gone through: look up its transaction before paying again.
 * Throws if no answer starts within two minutes. Reading its body has no time limit.
 */
export async function sendPayment(
  payment: PreparedPayment,
  options: { method?: string; headers?: HeadersInit; fetch?: typeof fetch; signal?: AbortSignal; credentials?: RequestCredentials } = {},
): Promise<PaymentResponse> {
  const method = (options.method ?? "GET").toUpperCase();
  const headers = new Headers(options.headers);
  // A signed transaction is too large for a header.
  headers.set(HEADER_PAYMENT_SIGNATURE, "body");
  headers.set("content-type", "application/json");
  // A PQ402 checkout looks up the order that it priced by this.
  const orderDigest = payment.terms?.extra?.orderDigest;
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new Error("The server didn't answer in time.")), PAYMENT_TIMEOUT_MS);
  const response = await (options.fetch ?? fetch)(payment.url, {
    method: method === "GET" || method === "HEAD" ? "POST" : method,
    headers,
    body: JSON.stringify({ ...(orderDigest !== undefined && { orderDigest }), fulfillmentClaim: payment.fulfillmentClaim, paymentPayload: payment.payload }),
    redirect: "manual",
    credentials: options.credentials,
    signal: options.signal ? follow([options.signal, timeout.signal]) : timeout.signal,
  }).finally(() => clearTimeout(timer));
  const receipt = readReceipt(response);
  return { response, receipt, receiptProblem: receiptProblem(receipt, payment) };
}

/** Why the server refused a payment, from its second 402 answer. */
export function refusalReason(response: Response): string {
  try {
    const { error } = decodeHeaderJson<PaymentRequired>(response.headers.get(HEADER_PAYMENT_REQUIRED) ?? "");
    return typeof error === "string" ? error : "no reason given";
  } catch {
    return "no reason given";
  }
}

/** Calls an API. Error statuses are returned; no answer, or one that isn't a JSON object, throws. */
export async function callJson(
  fetchImpl: typeof fetch,
  url: string,
  post?: unknown,
): Promise<{ status: number; body: unknown }> {
  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(60_000),
    ...(post === undefined
      ? {}
      : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(post) }),
  });
  const body: unknown = await readJson(response).catch(() => null);
  if (typeof body !== "object" || body === null) {
    throw new Error(`${url} did not answer with JSON (HTTP ${response.status})`);
  }
  return { status: response.status, body };
}

async function temporaryWallet(
  api: string,
  fetchImpl: typeof fetch,
  onAddress: (address: string) => void,
): Promise<TxV2Signer> {
  const signer = agentFromKeypair(deriveMlDsa44Keypair(randomWalletSeed()));
  const address = base58Encode(signer.address);
  onAddress(address);
  const { status, body } = await callJson(fetchImpl, `${api}/demo/faucet`, { address });
  if (status !== 200) {
    // The code alone doesn't say what to do, such as when the test network has ended. A terminal or a model may read this, so
    // the answer is short, stays JSON, whose quotes a server can't end, and has no control or invisible characters.
    throw new Error(`The faucet answered HTTP ${status}: ${JSON.stringify(body).slice(0, 260).replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "?")}`);
  }
  return signer;
}

function readReceipt(response: Response): SignedDeliveryReceipt | null {
  try {
    return decodeHeaderJson<SignedDeliveryReceipt | null>(response.headers.get(HEADER_PQ402_RECEIPT) ?? "");
  } catch {
    return null;
  }
}

/** Why a receipt doesn't prove this payment, or null if it does. */
export function receiptProblem(receipt: SignedDeliveryReceipt | null, payment: PreparedPayment): string | null {
  if (!receipt) return "missing or unreadable";
  const { valid, reason } = verifyDeliveryReceipt(receipt, payment.receiptKey);
  if (!valid) return reason ?? "invalid";
  const { fields } = receipt;
  if (fields.transaction !== payment.transaction) return "for another transaction";
  if (fields.payer !== payment.payer) return "for another payer";
  if (fields.network !== payment.terms.network) return "for another network";
  const { payTo, splits } = paymentRecipients(payment.terms);
  if (fields.payTo !== payTo) return "for another recipient";
  if (fields.amount !== payment.terms.amount) return "for another amount";
  if (canonicalJson(fields.splits) !== canonicalJson(splits)) return "for another split";
  if (fields.order !== orderFromTerms(payment.terms)) return "for another order";
  const body = payment.payload.payload;
  if (body.mode === NETWORK_MAINNET_BRIDGE) {
    if (fields.asset !== payment.terms.asset) return "for another asset";
    if (fields.resource !== payment.url) return "for another URL";
    if (fields.authorizationHash !== body.authorization.hash) return "for another authorization";
    if (fields.qavviCapsuleReview !== body.authorization.fields.qavviCapsuleReview) return "for another review";
    if (canonicalJson(fields.qavviVerdict) !== canonicalJson(body.authorization.fields.qavviVerdict)) return "without the verdict of the review";
    const { transactionDigest } = body.authorization.fields;
    if (fields.transactionDigest !== transactionDigest) return "for another transaction digest";
    const { signedTransaction } = payment as { signedTransaction?: unknown };
    const signed = body.signedTransaction ? base64ToBytes(body.signedTransaction) : signedTransaction;
    // A payment that was saved as text may have lost its bytes. The digest was compared either way.
    if (transactionDigest !== undefined && signed instanceof Uint8Array) {
      const { messageSha256, messageBlake3 } = digestBridgeTransaction(signed);
      if (fields.messageSha256 !== messageSha256 || fields.messageBlake3 !== messageBlake3) return "for other transaction bytes";
    }
  }
  return null;
}
