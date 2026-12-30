import { ed25519 } from "@noble/curves/ed25519.js";
import {
  base58Decode,
  base64ToBytes,
  bytesToBase64,
  bytesToHex,
  decodeHeaderJson,
  EdgenetRpc,
  encodeHeaderJson,
  equalBytes,
  HEADER_PAYMENT_RESPONSE,
  HEADER_PAYMENT_SIGNATURE,
  isMainnetWallet,
  isSecureUrl,
  PaymentLimitError,
  randomBytes,
  readTerms,
  type PaymentRequirements,
} from "../index.js";
import { utf8ToBytes } from "../bytes.js";
import { isObject } from "../checks.js";
import { follow } from "../client/in-time.js";
import {
  buildExactTransaction,
  canBePaid,
  EXACT_USDC,
  MAX_MEMO_BYTES,
  parseExactTransaction,
  takesVersion0,
  TOKEN_PROGRAMS,
  type ExactNetwork,
} from "./transaction.js";

/** Longer than a facilitator may take, so a slow payment isn't given up on early. */
const PAYMENT_TIMEOUT_MS = 120_000;
const TERMS_TIMEOUT_MS = 30_000;
/** For the buyer's own RPC server. The seller has answered by then, and the caller waits for that answer. */
const LOOKUP_TIMEOUT_MS = 10_000;
/** Node.js reads 16 KB of headers in all. */
const MAX_HEADER = 12_000;

/** Whoever holds the Ed25519 key that pays. `mainnetWalletFromSecretKey` makes one, for devnet too. */
export interface ExactWallet {
  address: string;
  /** Takes a serialized version 0 transaction with two signers and returns it with this wallet's signature. It must not send or change it. */
  signTransaction(transaction: Uint8Array): Promise<Uint8Array> | Uint8Array;
}

export interface ExactPaymentOptions {
  wallet: ExactWallet;
  network: ExactNetwork;
  /** Your own RPC server for this network. It alone decides whether a payment counts as made. */
  rpc: EdgenetRpc | string;
  /** The most to pay, in the token's smallest unit. There is no default. */
  maxAmount: bigint;
  /** The mint of the only token to pay with. Defaults to USDC. */
  asset?: string;
  /** Called with the exact transaction before the wallet is asked to sign. If it throws, nothing is signed or sent. */
  beforeSign?: (request: ExactSignRequest) => Promise<void> | void;
  /** Aborting it ends the wait for `beforeSign`, the wallet and the RPC server. A signature that comes later is dropped. */
  signal?: AbortSignal | null;
  fetch?: typeof fetch;
}

export interface ExactSignRequest {
  url: string;
  terms: PaymentRequirements;
  payer: string;
  /** A copy of the unsigned transaction. */
  transaction: Uint8Array;
}

export interface PreparedExactPayment {
  url: string;
  terms: PaymentRequirements;
  payer: string;
  /** For the `PAYMENT-SIGNATURE` header. Whoever has it can have it settled until its blockhash expires, in a minute or two. */
  header: string;
  /** What the buyer signed. The transaction on the chain has to be exactly this. */
  message: Uint8Array;
}

export interface ExactResult {
  response: Response;
  /** Null if the server didn't ask for one. */
  payment: PreparedExactPayment | null;
  /**
   * The ID that the server gave, if the fee payer signed this payment with it, or an empty string. If it is missing or can't be
   * found, that proves nothing: the payment may have landed, also with another ID.
   */
  transaction: string;
  /**
   * "yes" only if your own RPC server shows exactly this payment as confirmed. After "unknown", don't make a new payment. Look
   * at the latest transactions of the wallet, or pass `payment` to `sendExactPayment` again.
   */
  paid: "no" | "yes" | "unknown";
}

/** Thrown after a payment was sent, if no answer came. */
export class ExactPaymentError extends Error {
  /** It may have gone through. */
  readonly paid = "unknown";
  readonly payment: PreparedExactPayment;
  constructor(payment: PreparedExactPayment, cause: unknown) {
    super(
      "The payment was sent, but no answer came. It may have gone through, so don't make a new one. " +
        "Pass `payment` to sendExactPayment again, which can't pay twice, or look for it among the latest transactions of the wallet",
      { cause },
    );
    this.payment = payment;
    this.name = "ExactPaymentError";
  }
}

/** Whether this client can pay the offer: the scheme says to refuse whatever part of it isn't understood. */
export function isExactOffer(offer: unknown, network: string, asset: string): offer is PaymentRequirements {
  if (!isObject(offer) || offer.scheme !== "exact" || offer.network !== network || offer.asset !== asset) return false;
  const { feePayer, memo, splits, ataCreationRequired, transactionVersions, assetTransferMethod, paymentFlow } = isObject(offer.extra) ? offer.extra : {};
  return (
    typeof offer.amount === "string" && /^[1-9][0-9]{0,19}$/.test(offer.amount) && BigInt(offer.amount) < 1n << 64n &&
    canBePaid(offer.payTo) &&
    isMainnetWallet(feePayer) &&
    // x402's own packages read an empty memo, and null for the splits or the flow, as if they weren't there.
    (memo === undefined || (typeof memo === "string" && utf8ToBytes(memo).length <= MAX_MEMO_BYTES && !memo.startsWith("pq402:"))) &&
    (splits === undefined || splits === null || (Array.isArray(splits) && splits.length === 0)) &&
    (ataCreationRequired === undefined || ataCreationRequired === false) &&
    takesVersion0(transactionVersions) &&
    assetTransferMethod === undefined &&
    (paymentFlow === undefined || paymentFlow === null || paymentFlow === "authorization" || paymentFlow === "upfront")
  );
}

/** Signs a payment for a 402 answer and sends nothing. Throws a `PaymentLimitError` if it costs more than `maxAmount`. */
export async function prepareExactPayment(url: string | URL, answer: Response, options: ExactPaymentOptions): Promise<PreparedExactPayment> {
  const { wallet, network, maxAmount, signal } = options;
  const address = new URL(url);
  if (!isSecureUrl(address)) throw new Error("A payment needs https, unless it is to localhost");
  if (!Object.hasOwn(EXACT_USDC, network)) throw new Error(`Unknown network ${String(network)}`);
  if (typeof maxAmount !== "bigint" || maxAmount < 0n) throw new Error("maxAmount must be a bigint of zero or more");
  const asset = options.asset ?? EXACT_USDC[network];
  const required = await unlessAborted(signal, () => readTerms(answer));
  if (required.x402Version !== 2) throw new Error("Only x402 version 2 is supported");
  const offers = required.accepts.filter((offer) => isExactOffer(offer, network, asset));
  const terms = offers.find((offer) => BigInt(offer.amount) <= maxAmount) ?? offers[0];
  if (!terms) throw new Error(`The server has no offer of the exact scheme on ${network} that can be paid here`);
  const amount = BigInt(terms.amount);
  if (amount > maxAmount) throw new PaymentLimitError(amount, maxAmount, "of the token's smallest unit");
  const { feePayer, memo } = terms.extra as { feePayer: string; memo?: string };
  const payer = wallet.address;
  if (!isMainnetWallet(payer)) throw new Error("The wallet's address isn't an ordinary Solana wallet");
  if (feePayer === payer || terms.payTo === payer) throw new Error("The wallet can't be the fee payer or the seller of its own payment");

  const rpc = toRpc(options.rpc, options.fetch);
  const [genesis, mint, { blockhash }] = await unlessAborted(signal, () =>
    Promise.all([
      rpc.call<string>("getGenesisHash"),
      rpc.call<{ value: { owner: string; data: [string, string] } | null }>("getAccountInfo", [asset, { encoding: "base64", commitment: "confirmed" }]),
      // Not the one that the terms may have: with a blockhash of another network, the payment could land there.
      rpc.getLatestBlockhash(),
    ]),
  );
  if (`solana:${String(genesis).slice(0, 32)}` !== network) throw new Error(`The RPC server is not on ${network}`);
  const decimals = mint.value ? base64ToBytes(mint.value.data[0])[44] : undefined;
  if (!mint.value || !TOKEN_PROGRAMS.includes(mint.value.owner) || decimals === undefined) throw new Error("The asset isn't a token mint");
  const transaction = buildExactTransaction({
    feePayer,
    payer,
    payTo: terms.payTo,
    mint: asset,
    tokenProgram: mint.value.owner,
    decimals,
    amount,
    // Makes two payments with the same terms different.
    memo: memo || bytesToHex(randomBytes(16)),
    recentBlockhash: blockhash,
  });
  const { message } = parseExactTransaction(transaction);
  await unlessAborted(signal, () => options.beforeSign?.({ url: address.href, terms: structuredClone(terms), payer, transaction: transaction.slice() }));
  const signed = await unlessAborted(signal, () => wallet.signTransaction(transaction.slice()));
  const parsed = parseExactTransaction(signed);
  if (!equalBytes(parsed.message, message)) throw new Error("The wallet changed the transaction, so it isn't sent");
  if (!ed25519.verify(parsed.signatures[1]!, message, base58Decode(payer))) throw new Error("The wallet's signature isn't valid");

  const { resource, extensions } = required as typeof required & { extensions?: unknown };
  const header = encodeHeaderJson({ x402Version: 2, resource, accepted: terms, payload: { transaction: bytesToBase64(signed) }, ...(isObject(extensions) && { extensions }) });
  if (header.length > MAX_HEADER) throw new Error("The server's terms are too long to send back");
  return { url: address.href, terms, payer, header, message };
}

/**
 * Sends a payment with the original request. From here on the server can have it settled, whatever it answers. It can be sent
 * again without paying twice, for example after `settlement_pending`. Throws an `ExactPaymentError` if no answer comes. If
 * `signal` was aborted before the call, it throws the abort's reason instead, and this call sent nothing.
 */
export async function sendExactPayment(
  payment: PreparedExactPayment,
  init: RequestInit,
  options: Pick<ExactPaymentOptions, "rpc" | "fetch">,
): Promise<{ response: Response; transaction: string; paid: "yes" | "unknown" }> {
  const { fetch: fetchImpl = fetch } = options;
  // By name, because a spread leaves out what an object inherits, and a `Request` inherits all of it.
  const { method, body, signal } = init;
  signal?.throwIfAborted();
  const headers = new Headers(init.headers);
  headers.set(HEADER_PAYMENT_SIGNATURE, payment.header);
  const response = await send(fetchImpl, payment.url, { ...init, method, headers, body, signal }, PAYMENT_TIMEOUT_MS).catch((cause: unknown) => {
    throw new ExactPaymentError(payment, cause);
  });
  const transaction = readTransaction(response, payment);
  const paid = transaction !== "" && (await isPaid(toRpc(options.rpc, options.fetch), transaction, payment.message, signal)) ? "yes" : "unknown";
  return { response, transaction, paid };
}

/**
 * `fetch` that pays a 402 answer of any standard x402 server once, up to `maxAmount`. Follows no redirects. Throws an
 * `ExactPaymentError` if the payment was sent and no answer came. After any other error, nothing was sent.
 */
export async function exactFetch(input: string | URL, init: RequestInit | undefined, options: ExactPaymentOptions): Promise<ExactResult> {
  const { fetch: fetchImpl = fetch } = options;
  if (!isSecureUrl(new URL(input))) throw new Error("A payment needs https, unless it is to localhost");
  if (init?.body instanceof ReadableStream) throw new Error("The body can't be a stream, because it is sent twice");
  const signals = [init?.signal, options.signal].filter((item) => !!item);
  const signal = signals.length > 1 ? follow(signals) : signals[0];
  const response = await send(fetchImpl, input, { ...init, signal }, TERMS_TIMEOUT_MS);
  if (response.status !== 402) return { response, payment: null, transaction: "", paid: "no" };
  const payment = await prepareExactPayment(input, response, { ...options, signal });
  return { payment, ...(await sendExactPayment(payment, { ...init, signal }, options)) };
}

const toRpc = (rpc: EdgenetRpc | string, fetchImpl?: typeof fetch) => (typeof rpc === "string" ? new EdgenetRpc({ url: rpc, fetch: fetchImpl }) : rpc);

/** Asks without following redirects. The limit ends when the answer starts, so its body stays readable. */
async function send(fetchImpl: typeof fetch, url: string | URL, init: RequestInit, limitMs: number): Promise<Response> {
  const { signal } = init;
  const late = new AbortController();
  let timer!: ReturnType<typeof setTimeout>;
  const slow = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const reason = new DOMException("The server didn't answer in time", "TimeoutError");
      late.abort(reason);
      reject(reason);
    }, limitMs);
  });
  try {
    // Older browsers have no `AbortSignal.any`. There, the caller's signal goes to `fetch`, and the limit only ends the wait.
    const both = signal && "any" in AbortSignal ? follow([signal, late.signal]) : signal;
    return await Promise.race([fetchImpl(url, { ...init, redirect: "manual", signal: both ?? late.signal }), slow]);
  } finally {
    clearTimeout(timer);
  }
}

/** Ends the wait for a step once the caller aborts. What the step still gives is dropped. */
async function unlessAborted<T>(signal: AbortSignal | null | undefined, step: () => Promise<T> | T): Promise<T> {
  signal?.throwIfAborted();
  if (!signal) return step();
  let stop!: () => void;
  const aborted = new Promise<never>((_, reject) => signal.addEventListener("abort", (stop = () => reject(signal.reason))));
  try {
    // In a function of its own, because a step that throws at once would leave `aborted` without anyone to catch it.
    return await Promise.race([(async () => step())(), aborted]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** Only an ID with which the fee payer signed this payment. Any other would say on the chain that nothing was paid. */
function readTransaction(response: Response, { message, terms }: PreparedExactPayment): string {
  try {
    const { transaction } = decodeHeaderJson<{ transaction?: unknown }>(response.headers.get(HEADER_PAYMENT_RESPONSE)!);
    return typeof transaction === "string" && ed25519.verify(base58Decode(transaction), message, base58Decode(terms.extra!.feePayer as string)) ? transaction : "";
  } catch {
    return "";
  }
}

/** Whether the chain has exactly what was signed. A server can name any transaction. */
async function isPaid(rpc: EdgenetRpc, signature: string, message: Uint8Array, signal?: AbortSignal | null): Promise<boolean> {
  try {
    const limit = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
    const isOver = () => limit.aborted || Boolean(signal?.aborted);
    return await unlessAborted(signal, () => unlessAborted(limit, () => lookUp(rpc, signature, message, isOver)));
  } catch {
    // The payment was sent, so no error may take the place of the answer.
    return false;
  }
}

async function lookUp(rpc: EdgenetRpc, signature: string, message: Uint8Array, isOver: () => boolean): Promise<boolean> {
  for (let attempt = 0; attempt < 6 && !isOver(); attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 500));
    try {
      const params = [signature, { encoding: "base64", commitment: "confirmed", maxSupportedTransactionVersion: 0 }];
      const found = await rpc.call<{ transaction: [string, string]; meta: { err: unknown } | null } | null>("getTransaction", params);
      if (found) return found.meta?.err === null && equalBytes(parseExactTransaction(base64ToBytes(found.transaction[0])).message, message);
    } catch {
      // Says nothing about the payment.
    }
  }
  return false;
}
