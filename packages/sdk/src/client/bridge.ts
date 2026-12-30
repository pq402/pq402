import { bytesToBase64, randomBytes } from "../bytes.js";
import { signBridgeAuthorization, type BridgeAuthorizationFields, type SignedBridgeAuthorization } from "../bridge/authorization.js";
import { checkBridgeInstructions, type BridgeInspection } from "../bridge/instructions.js";
import {
  buildBridgeTransaction,
  checkSignedBridgeTransaction,
  DEFAULT_COMPUTE_UNIT_PRICE,
  digestBridgeTransaction,
  isMainnetWallet,
  type MainnetRpc,
  type MainnetWallet,
} from "../bridge/mainnet.js";
import { assertOwnFulfillment, orderFromTerms } from "../checkout/order.js";
import { isPaymentAmount, paymentRecipients } from "../checkout/splits.js";
import type { UnlockKey } from "../checkout/types.js";
import { ASSET_SOL, ASSET_USDC, NETWORK_MAINNET_BRIDGE, PQ402_API_BASE } from "../constants.js";
import type { MlDsaKeypair } from "../crypto/mldsa.js";
import { evidenceChallenge, qavviReviewChallenge, qavviReviewDigest } from "../qavvi/binding.js";
import { checkQavviVerdict, type QavviVerdict } from "../qavvi/verdict.js";
import { isBlockhash, RpcError, sleep, type SignatureStatus } from "../solana/rpc.js";
import { X402_VERSION, type PaymentRequirements } from "../x402/types.js";
import { readFacilitator, sendPayment, type PaymentResponse, type PreparedPayment } from "./pay.js";
import { PaymentLimitError, readTerms, usableOffers } from "./payment.js";
import { isUnclear } from "./unclear.js";
import { isSecureUrl } from "./url.js";

/** Longer than the minute or so in which a transaction can land, so one that lands is never too late. */
const AUTHORIZATION_MS = 600_000;
/** How far the buyer's clock may be behind. The rest of the ten minutes is for the transfer to land. */
const MAX_CLOCK_LAG_MS = 300_000;
const FINALITY_TIMEOUT_MS = 180_000;
const PREFLIGHT_FAILURE = -32002;
const SUBMIT_ATTEMPTS = 5;
/** Longer than the 60 to 90 seconds in which a transaction that the server has can still land. */
const SERVER_ATTEMPTS = 60;
const DEFAULT_POLL_MS = 2_000;
/** What the memo names until there is an authorization. */
const NO_HASH = "0".repeat(64);

/**
 * Pays with real money. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment
 * authorization and archival receipt.
 */
export interface BridgePaymentOptions {
  /** The Mainnet wallet that pays, with an ordinary Ed25519 key. */
  wallet: MainnetWallet;
  /** Your ML-DSA-65 key, which signs the authorization. */
  authorizationKey: MlDsaKeypair;
  /**
   * Your own Mainnet RPC server. Optional only for sellers that send the transfer themselves, which their terms say
   * with `extra.submit: "server"`. With it, a payment whose answer got lost is also looked up there.
   */
  rpc?: MainnetRpc;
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
   * Its challenge covers the digest of the exact transaction. The digest of the evidence it returns goes into the
   * authorization and the receipt, and so does its `verdict`, if there is one. If it throws, nothing is signed.
   */
  review?: (request: BridgeReviewRequest) => Promise<BridgeReviewResult> | BridgeReviewResult;
  /**
   * Puts the digest of the exact transaction into the authorization. The payment is then refused if any byte differs,
   * here and by the facilitator. Always on with `review`. Otherwise it is off, because some browser wallets add
   * instructions of their own, and such a payment would be refused before it is sent.
   */
  bindTransaction?: boolean;
  /** For a checkout with instant access. `payCheckout` sets it. An order that delivers to any other key is refused. */
  unlockKey?: UnlockKey;
  /** Called before the wallet is asked to sign, with what it would sign. If it throws, nothing is signed or sent. */
  beforeSign?: (request: BridgeSignRequest) => Promise<void> | void;
  /** Called with the signed payment before it is broadcast. Save it, and a crash can't cost you what you paid for. */
  onSigned?: (payment: PreparedBridgePayment) => Promise<void> | void;
}

export interface BridgeReviewResult {
  evidence: unknown;
  verdict?: QavviVerdict;
}

/** What `review` gets: copies, before anything is signed. */
export interface BridgeReviewRequest {
  url: string;
  terms: PaymentRequirements;
  /** The Mainnet wallet that pays. */
  payer: string;
  /** What the authorization will say, except for the review's digest. `transactionDigest` is already in it. */
  fields: BridgeAuthorizationFields;
  /** The hash of `fields`. The review has to name it. */
  challenge: string;
  recentBlockhash: string;
  lastValidBlockHeight: number;
  /**
   * The whole serialized transaction, unsigned. Its memo holds 64 zeros where the authorization's hash will be, because
   * that hash depends on this review. Every other byte is final.
   */
  transaction: Uint8Array;
  /** That transaction, decoded: every instruction, and its digests. */
  inspection: BridgeInspection;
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

/**
 * `payment` is null if the server asked for none. If the seller sends the transfer itself, only a receipt without a
 * `receiptProblem` proves that it was paid. Without one, give `payment` to `sendPayment` again before you pay anew.
 */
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
    this.paid = paid;
    this.payment = payment;
    this.name = "BridgePaymentError";
  }
}

/** Picks the first price that is within its limit. */
function chooseTerms(accepts: PaymentRequirements[], { maxLamports = 0n, maxUsdc = 0n }: BridgePaymentOptions): PaymentRequirements {
  const limits: Record<string, [bigint, string]> = {
    [ASSET_SOL]: [maxLamports, "lamports"],
    [ASSET_USDC]: [maxUsdc, "millionths of a USDC"],
  };
  const offers = usableOffers(accepts.filter((item) => item?.network === NETWORK_MAINNET_BRIDGE && [ASSET_SOL, ASSET_USDC].includes(item.asset)));
  if (offers.length === 0) throw new Error("The server doesn't accept Bridge Mode payments in SOL or USDC");
  if (offers.some((item) => !isPaymentAmount(item.amount))) {
    throw new Error("The server's price is not a positive whole number");
  }
  const affordable = offers.find((item) => BigInt(item.amount) <= limits[item.asset]![0]);
  if (affordable) return affordable;
  const [{ amount, asset }] = offers as [PaymentRequirements];
  throw new PaymentLimitError(BigInt(amount), ...limits[asset]!);
}

/** Terms can be nested so deeply that copying them fails. */
function copyTerms(terms: PaymentRequirements): PaymentRequirements {
  try {
    return structuredClone(terms);
  } catch (cause) {
    throw new Error("The server's terms can't be copied, so nothing was sent", { cause });
  }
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
  const { wallet } = options;
  if (answer.redirected) throw new Error(`The URL redirects. If you trust the new address, pay it directly: ${answer.url}`);
  if (!isSecureUrl(target)) throw new Error("Payments need https, except on localhost");
  const required = await readTerms(answer);
  // The server will refuse an authorization for any other URL, and by then the money is gone.
  if (required.resource?.url !== target.href) {
    throw new Error("The server names another URL than the one requested, so it couldn't match the payment");
  }
  const terms = chooseTerms(required.accepts, options);
  const { payTo, splits } = paymentRecipients(terms);
  const order = orderFromTerms(terms);
  assertOwnFulfillment(terms, options.unlockKey?.fulfillmentKey);
  const recipients = (splits ?? [{ payTo }]).map((item) => item.payTo);
  if (!recipients.every(isMainnetWallet)) throw new Error("The seller's address is not an ordinary Mainnet wallet");
  if (!isMainnetWallet(wallet.address)) throw new Error("The paying address is not an ordinary Mainnet wallet");
  if (recipients.includes(wallet.address)) throw new Error("The seller's address is the paying wallet");
  const byServer = isServerSubmit(terms);
  if (terms.extra?.submit === SUBMIT_REVIEWED && !options.review) {
    throw new Error("The seller takes only payments with a review by the optional @qavvi/capsules, so nothing was signed. Pass review: createQavviBridgeReview() from @pq402xyz/sdk/qavvi");
  }

  const { api, status, receiptKey } = await readFacilitator(options.api ?? PQ402_API_BASE, options.fetch ?? fetch);
  if (status.receiptPublicKey !== terms.extra?.receiptPublicKey) {
    throw new Error(`The server doesn't use the facilitator at ${api}`);
  }
  if (!status.modes?.includes(NETWORK_MAINNET_BRIDGE) || status.replayProtection?.ready === false) {
    throw new Error("The facilitator can't check Mainnet payments now. Try again later");
  }
  // The facilitator compares the time of the block with `expiresAt`, which comes from this clock. Without its time, this is NaN and never too much.
  if (Date.parse(status.startedAt!) + status.uptimeSeconds! * 1000 - Date.now() > MAX_CLOCK_LAG_MS) {
    throw new Error("This device's clock and the facilitator's differ. This one is over 5 minutes behind, so nothing was signed. Check it and try again");
  }
  const { blockhash, lastValidBlockHeight } = byServer ? termsBlockhash(terms) : await latestBlockhash(options.rpc);

  const fields: BridgeAuthorizationFields = {
    network: NETWORK_MAINNET_BRIDGE,
    payerPublicKey: bytesToBase64(options.authorizationKey.publicKey),
    payTo,
    amount: terms.amount,
    asset: terms.asset,
    resource: target.href,
    nonce: bytesToBase64(randomBytes(16)),
    expiresAt: new Date(Date.now() + AUTHORIZATION_MS).toISOString(),
    ...(splits !== undefined && { splits }),
    ...(order !== undefined && { order }),
  };
  const build = (authorizationHash: string) =>
    buildBridgeTransaction({
      payer: wallet.address,
      payTo,
      asset: terms.asset,
      amount: BigInt(terms.amount),
      splits,
      authorizationHash,
      recentBlockhash: blockhash,
      computeUnitPrice: options.computeUnitPrice,
    });
  const only = { payer: wallet.address, payTo, asset: terms.asset, amount: terms.amount, splits };
  /** Every instruction has to be one that these terms ask for. */
  const inspect = (transaction: Uint8Array, authorizationHash: string) => {
    const checked = checkBridgeInstructions(transaction, { ...only, authorizationHash, computeUnitPrice: options.computeUnitPrice ?? DEFAULT_COMPUTE_UNIT_PRICE });
    if (!checked.ok) throw new Error("The transaction isn't exactly the payment that was asked for, so nothing was signed");
    return checked.inspection;
  };
  // The digest leaves out the authorization's hash, which doesn't exist yet.
  const draft = build(NO_HASH);
  if (options.review || options.bindTransaction) fields.transactionDigest = digestBridgeTransaction(draft).transactionDigest;
  if (options.review) {
    // The review names the hash without its own digest, which can only be added afterwards.
    const challenge = qavviReviewChallenge(fields);
    const review = await options.review({
      url: target.href,
      terms: copyTerms(terms),
      payer: wallet.address,
      fields: structuredClone(fields),
      challenge,
      recentBlockhash: blockhash,
      lastValidBlockHeight,
      transaction: draft.slice(),
      inspection: inspect(draft, NO_HASH),
    });
    if (evidenceChallenge(review?.evidence) !== challenge) throw new Error("The review is for another payment, so nothing was signed");
    fields.qavviCapsuleReview = qavviReviewDigest(review.evidence);
    if (review.verdict === undefined && terms.extra?.submit === SUBMIT_REVIEWED) {
      throw new Error("The seller asks for the review's verdict, and this review has none, so nothing was signed");
    }
    if (review.verdict !== undefined) {
      fields.qavviVerdict = { ...review.verdict };
      if (checkQavviVerdict({ ...fields, payer: wallet.address }) !== null) throw new Error("The review's verdict is for another payment, so nothing was signed");
    }
  }
  const authorization = signBridgeAuthorization(fields, options.authorizationKey);
  const unsigned = build(authorization.hash);
  const { transactionDigest } = fields;
  if (transactionDigest !== undefined && digestBridgeTransaction(unsigned).transactionDigest !== transactionDigest) {
    throw new Error("The transaction changed after it was authorized, so nothing was sent");
  }
  if (options.review) inspect(unsigned, authorization.hash);
  await options.beforeSign?.({
    url: target.href,
    terms: copyTerms(terms),
    payer: wallet.address,
    authorization: structuredClone(authorization),
    transaction: unsigned.slice(),
    recentBlockhash: blockhash,
    lastValidBlockHeight,
  });
  const signedTransaction = await wallet.signTransaction(unsigned.slice());
  // The payment itself has to be unchanged, or the facilitator would refuse it after the money has moved.
  const checked = checkSignedBridgeTransaction(signedTransaction, {
    payer: wallet.address,
    payTo,
    splits,
    asset: terms.asset,
    amount: BigInt(terms.amount),
    authorizationHash: authorization.hash,
    transactionDigest,
    qavviCapsuleReview: fields.qavviCapsuleReview,
    qavviVerdict: fields.qavviVerdict,
  });
  if ("reason" in checked) {
    throw new Error(
      checked.reason === "invalid_transfer_signature"
        ? "The wallet didn't sign the transaction"
        : checked.reason === "transaction_digest_mismatch"
          ? "The wallet changed the authorized transaction, so it wasn't sent. Use one that signs it unchanged"
          : "The wallet changed the payment, so it wasn't sent",
    );
  }
  const { transaction } = checked;
  return {
    url: target.href,
    payload: {
      x402Version: X402_VERSION,
      resource: required.resource,
      accepted: terms,
      payload: {
        mode: NETWORK_MAINNET_BRIDGE,
        authorization,
        transaction,
        ...(byServer && { signedTransaction: bytesToBase64(signedTransaction) }),
      },
    },
    terms,
    payer: wallet.address,
    transaction,
    receiptKey,
    api,
    signedTransaction,
    lastValidBlockHeight,
  };
}

/**
 * `extra.submit` of terms whose buyer sends the transfer, but only with a review and its verdict. SDKs from 0.7.0 refuse a
 * value that they don't know before they sign, so a buyer without a review keeps the money.
 */
export const SUBMIT_REVIEWED = "client-reviewed";

/** Whether the seller sends the transfer. Any other value is a kind of payment that this version doesn't know. */
function isServerSubmit(terms: PaymentRequirements): boolean {
  const submit = terms.extra?.submit;
  if (submit !== undefined && submit !== "server" && submit !== SUBMIT_REVIEWED) throw new Error("The server asks for a kind of submission that isn't supported");
  return submit === "server";
}

/** A wrong blockhash costs nothing: the transfer then can't land. */
function termsBlockhash({ extra }: PaymentRequirements): { blockhash: string; lastValidBlockHeight: number } {
  const { recentBlockhash: blockhash, lastValidBlockHeight } = extra ?? {};
  if (!isBlockhash(blockhash, lastValidBlockHeight)) throw new Error("The payment terms have no valid recent blockhash");
  return { blockhash: blockhash as string, lastValidBlockHeight: lastValidBlockHeight as number };
}

async function latestBlockhash(rpc: MainnetRpc | undefined): Promise<{ blockhash: string; lastValidBlockHeight: number }> {
  if (!rpc) throw new Error("This seller doesn't send the transfer itself, so the payment needs `rpc`, your own Mainnet RPC server");
  await rpc.assertMainnet();
  return rpc.getLatestBlockhash();
}

/**
 * Sends the transfer and waits until it is finalized. Sending it again is safe: it is the same
 * transaction, which can land only once. Throws a `BridgePaymentError` that says whether money moved.
 * An earlier call may have sent it, so if the server refuses it, this waits, for a minute or more,
 * until it is found or can't land anymore.
 */
export async function broadcastBridgePayment(payment: PreparedBridgePayment, rpc: MainnetRpc): Promise<void> {
  return broadcast(payment, rpc);
}

/** `first` only if this payment can't have been sent before. A refusal then settles it at once. */
async function broadcast(payment: PreparedBridgePayment, rpc: MainnetRpc, first?: boolean): Promise<void> {
  const fail = (message: string, paid: "no" | "unknown") => new BridgePaymentError(message, paid, payment);
  let refused = "";
  let processed = false;
  try {
    await rpc.sendTransaction(payment.signedTransaction);
  } catch (error) {
    // Only a failed simulation guarantees that this call sent nothing.
    if (error instanceof RpcError && error.code === PREFLIGHT_FAILURE) {
      refused = `. Mainnet refused it: ${error.message}`;
      // Then it is on the chain, whatever a server that lags behind says next.
      processed = /already.*processed/i.test(error.message);
      if (first && !processed && !(await rpc.getSignatureStatus(payment.transaction).catch(() => "unknown"))) throw fail(`Not paid. Mainnet refused the transfer: ${error.message}`, "no");
    }
  }
  const deadline = Date.now() + FINALITY_TIMEOUT_MS;
  let missing = 0;
  /** A finalized slot in which the transaction could no longer land. */
  let expired: number | undefined;
  while (Date.now() < deadline) {
    try {
      // In this order: whoever has seen that slot and doesn't know the transaction now never will.
      // A proxy may refuse this method. Then a transfer that landed can still be found, but a missing one is never called expired.
      const epoch = await rpc.call<{ absoluteSlot: number; blockHeight: number } | null>("getEpochInfo", [{ commitment: "finalized" }]).catch(() => null);
      if (epoch?.absoluteSlot && epoch.blockHeight > payment.lastValidBlockHeight) expired ??= epoch.absoluteSlot;
      const { context, value } = await rpc.call<{ context: { slot: number }; value: Array<SignatureStatus | null> }>("getSignatureStatuses", [
        [payment.transaction],
        { searchTransactionHistory: true },
      ]);
      const status = value[0];
      processed ||= !!status;
      if (status?.confirmationStatus === "finalized") {
        if (!status.err) return;
        throw fail("Not paid. The transfer failed on Mainnet. Only the network fee was charged", "no");
      }
      if (!status) {
        // Another server may have answered this, and it can lag. Only one that has reached the slot counts.
        if (!processed && context.slot >= expired!) missing += 1;
        if (missing >= 3) throw fail(`Not paid. The transfer didn't land in time and no longer can${refused}`, "no");
        // What the server refused isn't forced on it.
        if (expired === undefined && !refused) await rpc.sendTransaction(payment.signedTransaction, true);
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
 * Aborting `init.signal` stops the payment until it is sent, and afterwards only the wait for an answer.
 */
export async function bridgeFetch(url: string | URL, init: RequestInit | undefined, options: BridgePaymentOptions): Promise<BridgeResult> {
  const fetchImpl = options.fetch ?? fetch;
  if (init?.body) throw new Error("A paid request carries the payment as its body, so it can't have another");
  const first = await fetchImpl(url, init);
  if (first.status !== 402) return { response: first, payment: null, receipt: null, receiptProblem: null };
  const signal = init?.signal ?? undefined;
  const payment = await prepareBridgePayment(url, first, {
    ...options,
    async beforeSign(request) {
      await options.beforeSign?.(request);
      signal?.throwIfAborted();
    },
  });
  const checkAborted = () => {
    if (signal?.aborted) throw new BridgePaymentError("Not paid. Cancelled before anything was sent", "no", payment);
  };
  checkAborted();
  await options.onSigned?.(payment);
  checkAborted();
  const byServer = isServerSubmit(payment.terms);
  // Without `rpc`, such a payment was refused before it was signed.
  if (!byServer) await broadcast(payment, options.rpc!, true);

  // Showing the same proof again isn't a second payment. Neither is sending the same signed transaction again: it can land only once.
  const attempts = byServer ? SERVER_ATTEMPTS : SUBMIT_ATTEMPTS;
  const pollMs = options.rpc?.pollMs ?? DEFAULT_POLL_MS;
  const deadline = Date.now() + FINALITY_TIMEOUT_MS;
  for (let attempt = 1; ; attempt += 1) {
    let result: PaymentResponse | null = null;
    let problem = "";
    try {
      result = await sendPayment(payment, {
        method: init?.method,
        headers: init?.headers,
        fetch: fetchImpl,
        credentials: init?.credentials,
        signal,
      });
    } catch (error) {
      problem = (error as Error).message;
      if (!byServer) throw new BridgePaymentError(`Paid, but the server didn't answer: ${problem}`, "yes", payment);
    }
    if (result && (result.receipt || !(await isUnclear(result.response, byServer)))) return { ...result, payment };
    const last = attempt === attempts || Date.now() > deadline || signal?.aborted;
    if (last && !byServer) return { ...result!, payment };
    // Not awaited: the payment is sent, so a body that won't close must not stop this.
    void result?.response.body?.cancel().catch(() => undefined);
    if (last) {
      const status = await options.rpc?.getSignatureStatus(payment.transaction).catch(() => null);
      const paid = status?.confirmationStatus === "finalized" ? (status.err ? "no" : "yes") : "unknown";
      throw new BridgePaymentError(
        `The seller gave no clear answer${problem && `: ${problem}`}. Send the same payment again, or look up ${payment.transaction}, before paying anew`,
        paid,
        payment,
      );
    }
    await sleep(pollMs);
  }
}
