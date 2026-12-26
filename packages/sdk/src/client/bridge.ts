import { ed25519 } from "@noble/curves/ed25519.js";
import { base58Decode, base58Encode } from "../base58.js";
import { bytesToBase64, randomBytes } from "../bytes.js";
import { signBridgeAuthorization, type BridgeAuthorizationFields, type SignedBridgeAuthorization } from "../bridge/authorization.js";
import {
  buildBridgeTransaction,
  findBridgeTransfer,
  isMainnetWallet,
  parseLegacyTransaction,
  sleep,
  type MainnetRpc,
  type MainnetWallet,
} from "../bridge/mainnet.js";
import { decodeReceiptKey } from "../bridge/trust.js";
import { ASSET_SOL, ASSET_USDC, NETWORK_MAINNET_BRIDGE, PQ402_API_BASE, U64_MAX } from "../constants.js";
import type { MlDsaKeypair } from "../crypto/mldsa.js";
import type { FacilitatorStatus } from "../facilitator/core.js";
import { evidenceChallenge, qavviReviewChallenge, qavviReviewDigest } from "../qavvi/binding.js";
import { RpcError } from "../solana/rpc.js";
import { X402_VERSION, type PaymentRequirements } from "../x402/types.js";
import { callJson, refusalReason, sendPayment, type PaymentResponse, type PreparedPayment } from "./pay.js";
import { PaymentLimitError, readTerms } from "./payment.js";
import { isSecureUrl } from "./url.js";

/** Longer than the minute or so in which a transaction can land, so one that lands is never too late. */
const AUTHORIZATION_MS = 600_000;
const FINALITY_TIMEOUT_MS = 180_000;
const PREFLIGHT_FAILURE = -32002;
/** Refusals that don't use the payment up and often pass by themselves. */
const TEMPORARY = ["transaction_not_finalized", "mainnet_unavailable", "payment_store_unavailable", "rate_limited"];
const SUBMIT_ATTEMPTS = 5;

/**
 * Pays with real money. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment
 * authorization and archival receipt.
 */
export interface BridgePaymentOptions {
  /** The Mainnet wallet that pays, with an ordinary Ed25519 key. */
  wallet: MainnetWallet;
  /** Your ML-DSA-65 key, which signs the authorization. */
  authorizationKey: MlDsaKeypair;
  rpc: MainnetRpc;
  /** The most to pay in SOL, in lamports. There is no default: without it, SOL is refused. Network fees come on top. */
  maxLamports?: bigint;
  /** The most to pay in USDC, in its smallest unit. There is no default: without it, USDC is refused. */
  maxUsdc?: bigint;
  /** API base of the facilitator to trust. Defaults to PQ402's own. */
  api?: string;
  fetch?: typeof fetch;
  /** Priority fee, in millionths of a lamport for each of 100,000 compute units. The default adds 1,000 lamports. */
  computeUnitPrice?: bigint;
  /**
   * An optional review by `@qavvi/capsules`, such as `createQavviBridgeReview()`. Called before anything is signed.
   * The digest of the evidence it returns goes into the authorization and the receipt. If it throws, nothing is signed.
   */
  review?: (request: BridgeReviewRequest) => Promise<{ evidence: unknown }> | { evidence: unknown };
  /** Called before the wallet is asked to sign, with what it would sign. If it throws, nothing is signed or sent. */
  beforeSign?: (request: BridgeSignRequest) => Promise<void> | void;
  /** Called with the signed payment before it is broadcast. Save it, and a crash can't cost you what you paid for. */
  onSigned?: (payment: PreparedBridgePayment) => Promise<void> | void;
}

/** What `review` gets: copies, before anything is signed. */
export interface BridgeReviewRequest {
  url: string;
  terms: PaymentRequirements;
  /** The Mainnet wallet that pays. */
  payer: string;
  /** What the authorization will say, except for the review's digest. */
  fields: BridgeAuthorizationFields;
  /** The hash of `fields`. The review has to name it. */
  challenge: string;
  recentBlockhash: string;
  lastValidBlockHeight: number;
}

/** What `beforeSign` gets: copies, so changing them doesn't change the payment. */
export interface BridgeSignRequest {
  url: string;
  terms: PaymentRequirements;
  /** The Mainnet wallet that pays. */
  payer: string;
  /** Already signed with ML-DSA-65. On its own it can't move money. */
  authorization: SignedBridgeAuthorization;
  /** The unsigned Mainnet transaction. The memo in it names `authorization.hash`. */
  transaction: Uint8Array;
  recentBlockhash: string;
  /** The transaction can't land after this block, about a minute from now. */
  lastValidBlockHeight: number;
}

/** `transaction` is its Mainnet signature. */
export interface PreparedBridgePayment extends PreparedPayment {
  signedTransaction: Uint8Array;
  lastValidBlockHeight: number;
}

/** `payment` is null if the server asked for none. */
export type BridgeResult =
  | (PaymentResponse & { payment: PreparedBridgePayment })
  | { response: Response; payment: null; receipt: null; receiptProblem: null };

/** Thrown once a payment is signed. If `paid` isn't "no", give `payment` to `sendPayment` instead of paying again. */
export class BridgePaymentError extends Error {
  /** Whether the money moved. */
  readonly paid: "yes" | "no" | "unknown";
  readonly payment: PreparedBridgePayment;
  constructor(message: string, paid: "yes" | "no" | "unknown", payment: PreparedBridgePayment) {
    super(message);
    this.name = "BridgePaymentError";
    this.paid = paid;
    this.payment = payment;
  }
}

/** Picks the first price that is within its limit. */
function chooseTerms(accepts: PaymentRequirements[], { maxLamports = 0n, maxUsdc = 0n }: BridgePaymentOptions): PaymentRequirements {
  const limits: Record<string, [bigint, string]> = {
    [ASSET_SOL]: [maxLamports, "lamports"],
    [ASSET_USDC]: [maxUsdc, "millionths of a USDC"],
  };
  const offers = accepts.filter((item) => item.network === NETWORK_MAINNET_BRIDGE && Object.hasOwn(limits, item.asset));
  if (offers.length === 0) throw new Error("The server doesn't accept Bridge Mode payments in SOL or USDC");
  if (offers.some((item) => !/^[1-9][0-9]{0,19}$/.test(item.amount) || BigInt(item.amount) > U64_MAX)) {
    throw new Error("The server's price is not a positive whole number");
  }
  const affordable = offers.find((item) => BigInt(item.amount) <= limits[item.asset]![0]);
  if (affordable) return affordable;
  const [{ amount, asset }] = offers as [PaymentRequirements];
  throw new PaymentLimitError(BigInt(amount), ...limits[asset]!);
}

/**
 * Checks the terms of a 402 answer, signs an ML-DSA-65 authorization for them, then has the wallet
 * sign a Mainnet transaction that names it. Nothing is sent, so whatever fails here costs nothing.
 */
export async function prepareBridgePayment(
  url: string | URL,
  answer: Response,
  options: BridgePaymentOptions,
): Promise<PreparedBridgePayment> {
  const target = new URL(url);
  target.hash = "";
  const { wallet, rpc } = options;
  if (answer.redirected) throw new Error(`The URL redirects. If you trust the new address, pay it directly: ${answer.url}`);
  if (!isSecureUrl(target)) throw new Error("Payments need https, except on localhost");
  const required = await readTerms(answer);
  // The server will refuse an authorization for any other URL, and by then the money is gone.
  if (required.resource?.url !== target.href) {
    throw new Error("The server names another URL than the one requested, so it couldn't match the payment");
  }
  const terms = chooseTerms(required.accepts, options);
  if (!isMainnetWallet(terms.payTo)) throw new Error("The seller's address is not an ordinary Mainnet wallet");
  if (!isMainnetWallet(wallet.address)) throw new Error("The paying address is not an ordinary Mainnet wallet");
  if (terms.payTo === wallet.address) throw new Error("The seller's address is the paying wallet");

  const api = (options.api ?? PQ402_API_BASE).replace(/\/+$/, "");
  if (!isSecureUrl(new URL(api))) throw new Error("The facilitator needs https, except on localhost");
  const status = (await callJson(options.fetch ?? fetch, `${api}/status`)).body as Partial<FacilitatorStatus> & {
    replayProtection?: { ready?: boolean };
  };
  const receiptKey = decodeReceiptKey(status.receiptPublicKey);
  if (!receiptKey) throw new Error(`${api}/status has no receipt key`);
  if (status.receiptPublicKey !== terms.extra?.receiptPublicKey) {
    throw new Error(`The server doesn't use the facilitator at ${api}`);
  }
  if (!status.modes?.includes(NETWORK_MAINNET_BRIDGE) || status.replayProtection?.ready === false) {
    throw new Error("The facilitator can't check Mainnet payments now. Try again later");
  }
  await rpc.assertMainnet();
  const { blockhash, lastValidBlockHeight } = await rpc.getLatestBlockhash();

  const fields: BridgeAuthorizationFields = {
    network: NETWORK_MAINNET_BRIDGE,
    payerPublicKey: bytesToBase64(options.authorizationKey.publicKey),
    payTo: terms.payTo,
    amount: terms.amount,
    asset: terms.asset,
    resource: target.href,
    nonce: bytesToBase64(randomBytes(16)),
    expiresAt: new Date(Date.now() + AUTHORIZATION_MS).toISOString(),
  };
  if (options.review) {
    // The review names the hash without its own digest, which can only be added afterwards.
    const challenge = qavviReviewChallenge(fields);
    const review = await options.review({
      url: target.href,
      terms: structuredClone(terms),
      payer: wallet.address,
      fields: { ...fields },
      challenge,
      recentBlockhash: blockhash,
      lastValidBlockHeight,
    });
    if (evidenceChallenge(review?.evidence) !== challenge) throw new Error("The review is for another payment, so nothing was signed");
    fields.qavviCapsuleReview = qavviReviewDigest(review.evidence);
  }
  const authorization = signBridgeAuthorization(fields, options.authorizationKey);
  const unsigned = buildBridgeTransaction({
    payer: wallet.address,
    payTo: terms.payTo,
    asset: terms.asset,
    amount: BigInt(terms.amount),
    authorizationHash: authorization.hash,
    recentBlockhash: blockhash,
    computeUnitPrice: options.computeUnitPrice,
  });
  await options.beforeSign?.({
    url: target.href,
    terms: structuredClone(terms),
    payer: wallet.address,
    authorization: structuredClone(authorization),
    transaction: unsigned.slice(),
    recentBlockhash: blockhash,
    lastValidBlockHeight,
  });
  const signedTransaction = await wallet.signTransaction(unsigned.slice());
  const transaction = checkSigned(signedTransaction, wallet.address, terms, authorization.hash);
  return {
    url: target.href,
    payload: {
      x402Version: X402_VERSION,
      resource: required.resource,
      accepted: terms,
      payload: { mode: NETWORK_MAINNET_BRIDGE, authorization, transaction },
    },
    terms,
    payer: wallet.address,
    transaction,
    receiptKey,
    signedTransaction,
    lastValidBlockHeight,
  };
}

/**
 * Wallets may add instructions of their own, such as a priority fee. The payment itself has to be
 * unchanged, or the facilitator would refuse it after the money has moved. Returns the signature.
 */
function checkSigned(signed: Uint8Array, payer: string, terms: PaymentRequirements, authorizationHash: string): string {
  const { signature, messageBytes, message } = parseLegacyTransaction(signed);
  const found = findBridgeTransfer(message, { payTo: terms.payTo, asset: terms.asset, authorizationHash });
  if ("reason" in found || found.payer !== payer || found.amount !== BigInt(terms.amount)) {
    throw new Error("The wallet changed the payment, so it wasn't sent");
  }
  if (!ed25519.verify(signature, messageBytes, base58Decode(payer))) throw new Error("The wallet didn't sign the transaction");
  return base58Encode(signature);
}

/**
 * Sends the transfer and waits until it is finalized. Sending it again is safe: it is the same
 * transaction, which can land only once. Throws a `BridgePaymentError` that says whether money moved.
 */
export async function broadcastBridgePayment(payment: PreparedBridgePayment, rpc: MainnetRpc): Promise<void> {
  const fail = (message: string, paid: "no" | "unknown") => new BridgePaymentError(message, paid, payment);
  try {
    await rpc.sendTransaction(payment.signedTransaction);
  } catch (error) {
    // Only a failed simulation guarantees that this call sent nothing. An earlier call may have, so look for it.
    if (error instanceof RpcError && error.code === PREFLIGHT_FAILURE) {
      const seen = await rpc.getSignatureStatus(payment.transaction).catch(() => "unknown");
      if (!seen) throw fail(`Not paid. Mainnet refused the transfer: ${error.message}`, "no");
    }
  }
  const deadline = Date.now() + FINALITY_TIMEOUT_MS;
  let missing = 0;
  while (Date.now() < deadline) {
    try {
      // In this order: a transaction that is still missing after its last valid block can't land anymore.
      const height = await rpc.getFinalizedBlockHeight();
      const status = await rpc.getSignatureStatus(payment.transaction);
      if (status?.confirmationStatus === "finalized") {
        if (!status.err) return;
        throw fail("Not paid. The transfer failed on Mainnet. Only the network fee was charged", "no");
      }
      if (!status) {
        // One server behind a shared RPC address can lag, so a single look isn't enough to say it is gone.
        missing = height > payment.lastValidBlockHeight ? missing + 1 : 0;
        if (missing >= 3) throw fail("Not paid. The transfer didn't land in time and no longer can", "no");
        if (missing === 0) await rpc.sendTransaction(payment.signedTransaction, true);
      }
    } catch (error) {
      if (error instanceof BridgePaymentError) throw error;
      // The RPC server may answer the next time.
    }
    await sleep(rpc.pollMs);
  }
  throw fail(`The transfer isn't final yet. Look up ${payment.transaction} before paying again`, "unknown");
}

/**
 * Requests a URL and, if it asks for a Bridge Mode payment, pays with real SOL or USDC and requests it
 * again. Pays at most once. A paid request is a POST whose body is the payment, so `init` can't have one.
 */
export async function bridgeFetch(url: string | URL, init: RequestInit | undefined, options: BridgePaymentOptions): Promise<BridgeResult> {
  const fetchImpl = options.fetch ?? fetch;
  if (init?.body) throw new Error("A paid request carries the payment as its body, so it can't have another");
  const first = await fetchImpl(url, init);
  if (first.status !== 402) return { response: first, payment: null, receipt: null, receiptProblem: null };
  const payment = await prepareBridgePayment(url, first, options);
  await options.onSigned?.(payment);
  await broadcastBridgePayment(payment, options.rpc);

  // Showing the same proof again isn't a second payment.
  for (let attempt = 1; ; attempt += 1) {
    let result: PaymentResponse;
    try {
      result = await sendPayment(payment, {
        method: init?.method,
        headers: init?.headers,
        fetch: fetchImpl,
        signal: init?.signal ?? undefined,
      });
    } catch (error) {
      throw new BridgePaymentError(`Paid, but the server didn't answer: ${(error as Error).message}`, "yes", payment);
    }
    const { response } = result;
    const temporary = response.status === 402 && TEMPORARY.includes(refusalReason(response));
    if (attempt === SUBMIT_ATTEMPTS || !(temporary || (response.status === 503 && !result.receipt))) return { ...result, payment };
    await response.body?.cancel();
    await sleep(options.rpc.pollMs);
  }
}

