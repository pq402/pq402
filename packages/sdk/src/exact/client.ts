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
import { isAddress } from "../base58.js";
import { isObject } from "../checks.js";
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
  /** The signature that the server gave, or an empty string. */
  transaction: string;
  /** "yes" only if your own RPC server shows exactly this payment as confirmed. After "unknown", look it up before paying again. */
  paid: "no" | "yes" | "unknown";
}

/** Whether this client can pay the offer: the scheme says to refuse whatever part of it isn't understood. */
export function isExactOffer(offer: unknown, network: string, asset: string): offer is PaymentRequirements {
  if (!isObject(offer) || offer.scheme !== "exact" || offer.network !== network || offer.asset !== asset) return false;
  const { feePayer, memo, splits, ataCreationRequired, transactionVersions, assetTransferMethod, paymentFlow = "authorization" } = isObject(offer.extra) ? offer.extra : {};
  return (
    typeof offer.amount === "string" && /^[1-9][0-9]{0,19}$/.test(offer.amount) && BigInt(offer.amount) < 1n << 64n &&
    canBePaid(offer.payTo) &&
    isMainnetWallet(feePayer) &&
    (memo === undefined || (typeof memo === "string" && memo !== "" && utf8ToBytes(memo).length <= MAX_MEMO_BYTES && !memo.startsWith("pq402:"))) &&
    (splits === undefined || (Array.isArray(splits) && splits.length === 0)) &&
    (ataCreationRequired === undefined || ataCreationRequired === false) &&
    takesVersion0(transactionVersions) &&
    assetTransferMethod === undefined &&
    (paymentFlow === "authorization" || paymentFlow === "upfront")
  );
}

/** Signs a payment for a 402 answer and sends nothing. Throws a `PaymentLimitError` if it costs more than `maxAmount`. */
export async function prepareExactPayment(url: string | URL, answer: Response, options: ExactPaymentOptions): Promise<PreparedExactPayment> {
  const { wallet, network, maxAmount } = options;
  const address = new URL(url);
  if (!isSecureUrl(address)) throw new Error("A payment needs https, unless it is to localhost");
  if (!Object.hasOwn(EXACT_USDC, network)) throw new Error(`Unknown network ${String(network)}`);
  if (typeof maxAmount !== "bigint" || maxAmount < 0n) throw new Error("maxAmount must be a bigint of zero or more");
  const asset = options.asset ?? EXACT_USDC[network];
  const required = await readTerms(answer);
  if (required.x402Version !== 2) throw new Error("Only x402 version 2 is supported");
  const terms = required.accepts.find((offer) => isExactOffer(offer, network, asset));
  if (!terms) throw new Error(`The server has no offer of the exact scheme on ${network} that can be paid here`);
  const amount = BigInt(terms.amount);
  if (amount > maxAmount) throw new PaymentLimitError(amount, maxAmount, "of the token's smallest unit");
  const { feePayer, memo, recentBlockhash } = terms.extra as { feePayer: string; memo?: string; recentBlockhash?: unknown };
  const payer = wallet.address;
  if (!isMainnetWallet(payer)) throw new Error("The wallet's address isn't an ordinary Solana wallet");
  if (feePayer === payer || terms.payTo === payer) throw new Error("The wallet can't be the fee payer or the seller of its own payment");

  const rpc = toRpc(options.rpc, options.fetch);
  const [genesis, mint] = await Promise.all([
    rpc.call<string>("getGenesisHash"),
    rpc.call<{ value: { owner: string; data: [string, string] } | null }>("getAccountInfo", [asset, { encoding: "base64", commitment: "confirmed" }]),
  ]);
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
    memo: memo ?? bytesToHex(randomBytes(16)),
    recentBlockhash: isAddress(recentBlockhash) ? recentBlockhash : (await rpc.getLatestBlockhash()).blockhash,
  });
  const { message } = parseExactTransaction(transaction);
  await options.beforeSign?.({ url: address.href, terms: structuredClone(terms), payer, transaction: transaction.slice() });
  const signed = await wallet.signTransaction(transaction.slice());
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
 * again without paying twice, for example after `settlement_pending`.
 */
export async function sendExactPayment(
  payment: PreparedExactPayment,
  init: { method?: string; headers?: HeadersInit; body?: BodyInit | null; signal?: AbortSignal | null },
  options: Pick<ExactPaymentOptions, "rpc" | "fetch">,
): Promise<{ response: Response; transaction: string; paid: "yes" | "unknown" }> {
  const { fetch: fetchImpl = fetch } = options;
  const headers = new Headers(init.headers);
  headers.set(HEADER_PAYMENT_SIGNATURE, payment.header);
  const signals = [AbortSignal.timeout(PAYMENT_TIMEOUT_MS), ...(init.signal ? [init.signal] : [])];
  const response = await fetchImpl(payment.url, { method: init.method, headers, body: init.body, redirect: "manual", signal: AbortSignal.any(signals) });
  const transaction = readTransaction(response);
  const paid = transaction !== "" && (await isPaid(toRpc(options.rpc, options.fetch), transaction, payment.message)) ? "yes" : "unknown";
  return { response, transaction, paid };
}

/** `fetch` that pays a 402 answer of any standard x402 server once, up to `maxAmount`. Follows no redirects. */
export async function exactFetch(input: string | URL, init: RequestInit | undefined, options: ExactPaymentOptions): Promise<ExactResult> {
  const { fetch: fetchImpl = fetch } = options;
  if (!isSecureUrl(new URL(input))) throw new Error("A payment needs https, unless it is to localhost");
  if (init?.body instanceof ReadableStream) throw new Error("The body can't be a stream, because it is sent twice");
  const signals = [AbortSignal.timeout(TERMS_TIMEOUT_MS), ...(init?.signal ? [init.signal] : [])];
  const response = await fetchImpl(input, { ...init, redirect: "manual", signal: AbortSignal.any(signals) });
  if (response.status !== 402) return { response, payment: null, transaction: "", paid: "no" };
  const payment = await prepareExactPayment(input, response, options);
  init?.signal?.throwIfAborted();
  return { payment, ...(await sendExactPayment(payment, init ?? {}, options)) };
}

const toRpc = (rpc: EdgenetRpc | string, fetchImpl?: typeof fetch) => (typeof rpc === "string" ? new EdgenetRpc({ url: rpc, fetch: fetchImpl }) : rpc);

function readTransaction(response: Response): string {
  try {
    const { transaction } = decodeHeaderJson<{ transaction?: unknown }>(response.headers.get(HEADER_PAYMENT_RESPONSE)!);
    return typeof transaction === "string" && base58Decode(transaction).length === 64 ? transaction : "";
  } catch {
    return "";
  }
}

/** Whether the chain has exactly what was signed. A server can name any transaction. */
async function isPaid(rpc: EdgenetRpc, signature: string, message: Uint8Array): Promise<boolean> {
  for (let attempt = 0; attempt < 6; attempt += 1) {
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
