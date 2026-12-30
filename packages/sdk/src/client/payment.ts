import { base58Encode } from "../base58.js";
import { base64ToBytes, bytesToBase64 } from "../bytes.js";
import { isWholeNumber } from "../checks.js";
import { ASSET_SOL, DEFAULT_MAX_LAMPORTS, NETWORK_EDGENET_PQ, NETWORK_LOCAL_SIM, NETWORK_MAINNET_BRIDGE } from "../constants.js";
import { assertOwnFulfillment, orderFromTerms } from "../checkout/order.js";
import { paymentRecipients } from "../checkout/splits.js";
import type { SplitPayment } from "../checkout/types.js";
import type { MlDsaKeypair } from "../crypto/mldsa.js";
import { EdgenetRpc } from "../solana/rpc.js";
import {
  addressBytes,
  attachSignature,
  buildDualSignedPaymentMessage,
  computeTransactionId,
  serializeTransactionV2,
  signerFromKeypair,
  unsignedTypedSignatures,
  type TxV2Signer,
} from "../solana/txv2.js";
import type { PaymentPayload, PaymentRequired, PaymentRequirements } from "../x402/types.js";
import { HEADER_PAYMENT_REQUIRED, X402_VERSION } from "../x402/types.js";
import { decodeHeaderJson } from "../x402/codec.js";
import { inTime } from "./in-time.js";

export interface ClientKeys {
  agent: TxV2Signer;
}

export function agentFromKeypair(keypair: MlDsaKeypair): TxV2Signer {
  return signerFromKeypair(keypair);
}

/** Terms are about 5 KB. An unknown server chooses the length, so it needs a limit. */
const MAX_TERMS_BYTES = 65_536;
/** Nothing is signed yet, so giving up costs nothing. */
const TERMS_TIMEOUT_MS = 30_000;

/** Reads the terms of a 402 answer from its header or, without one, from its body. */
export async function readTerms(response: Response): Promise<PaymentRequired> {
  try {
    const header = response.headers.get(HEADER_PAYMENT_REQUIRED);
    if (header) void response.body?.cancel().catch(() => undefined);
    const required = header ? decodeHeaderJson<PaymentRequired>(header) : (JSON.parse(await readShortBody(inTime(response, TERMS_TIMEOUT_MS))) as PaymentRequired);
    if (Array.isArray(required.accepts) && isFlat(required)) return required;
  } catch (error) {
    if ((error as Error).name === "TimeoutError") throw error;
    // Reported below, with the same message as JSON of another shape.
  }
  throw new Error("The 402 answer has no payment terms that PQ402 understands");
}

/** Terms are sent back after signing, and JSON.stringify throws on deep nesting. That has to show before anything is signed. */
export function isFlat(value: unknown, levels = 64): boolean {
  return typeof value !== "object" || !value || (levels > 0 && Object.values(value).every((item) => isFlat(item, levels - 1)));
}

/** For an answer that can hold more than terms, but not a paid result. Far more than PQ402 sends, and little enough to parse. */
export async function readJson(response: Response): Promise<unknown> {
  return JSON.parse(await readShortBody(response, 4_194_304));
}

/** Throws if there is no body, or a longer one. */
export async function readShortBody(response: Response | Request, limit = MAX_TERMS_BYTES): Promise<string> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.length;
    if (size > limit) {
      void reader.cancel().catch(() => undefined);
      throw new Error("Too long");
    }
    text += decoder.decode(value, { stream: true });
  }
}

/**
 * x402 v2, section 6.1, forbids paying an offer with a payment flow or transfer method that the client doesn't know.
 * A server can put anything into the list, also null.
 */
export function isUsable(offer: PaymentRequirements): boolean {
  const { paymentFlow = "upfront", assetTransferMethod } = offer?.extra ?? {};
  return (
    (["scheme", "network", "amount", "asset", "payTo"] as const).every((name) => typeof offer?.[name] === "string") &&
    (paymentFlow === "upfront" || paymentFlow === "authorization") &&
    assetTransferMethod === undefined
  );
}

/** The offers that this client may pay, in the server's order. Throws if there were some and it may pay none. */
export function usableOffers(accepts: PaymentRequirements[]): PaymentRequirements[] {
  const usable = accepts.filter(isUsable);
  if (usable.length < accepts.length && !usable[0]) throw new Error("Malformed offer, or unsupported payment flow or asset transfer method");
  return usable;
}

export function selectRequirement(
  required: PaymentRequired,
  preferredNetwork?: string,
): PaymentRequirements {
  const accepts = usableOffers(required.accepts ?? []);
  if (preferredNetwork) {
    const match = accepts.find((item) => item.network === preferredNetwork);
    if (match) return match;
  }
  const edgenet = accepts.find((item) => item.network === NETWORK_EDGENET_PQ);
  if (edgenet) return edgenet;
  if (accepts[0]) return accepts[0];
  throw new Error("PaymentRequired.accepts is empty");
}

/** Thrown before anything is signed, when a server asks for more than the client's limit. Both numbers are in `unit`. */
export class PaymentLimitError extends Error {
  readonly amount: bigint;
  readonly maxLamports: bigint;
  readonly unit: string;
  constructor(amount: bigint, maxLamports: bigint, unit = "lamports") {
    super(`The server asked for ${amount} ${unit}; the limit is ${maxLamports}`);
    this.amount = amount;
    this.maxLamports = maxLamports;
    this.unit = unit;
    this.name = "PaymentLimitError";
  }
}

/** Refuses terms the client cannot price in lamports, or that cost more than `maxLamports`. */
export function assertWithinLimit(
  requirements: PaymentRequirements,
  maxLamports: bigint = DEFAULT_MAX_LAMPORTS,
): void {
  if (requirements.asset !== ASSET_SOL && requirements.asset !== "lamports") {
    throw new Error(`Unsupported payment asset ${requirements.asset}`);
  }
  if (!isWholeNumber(requirements.amount)) {
    throw new Error("The server's price is not a whole number of lamports");
  }
  const amount = BigInt(requirements.amount);
  // Not `amount > maxLamports`: that is false for NaN, and a limit that isn't a number has to refuse.
  if (!(amount <= maxLamports)) throw new PaymentLimitError(amount, maxLamports);
}

/** What `beforeEdgenetSign` of an Edgenet payment gets: copies, so changing them doesn't change the payment. */
export interface EdgenetSignRequest {
  network: string;
  /** The facilitator, which signs too and pays the network fee. */
  feePayer: string;
  /** The ML-DSA-44 wallet that pays. */
  payer: string;
  /** The first recipient. */
  payTo: string;
  /** The total, in lamports. */
  amount: string;
  splits?: SplitPayment[];
  recentBlockhash: string;
  /** The exact TransactionV2 message that would be signed. */
  message: Uint8Array;
  /** Its BLAKE3 transaction ID, which every byte of the message goes into. */
  transaction: string;
}

export async function createPaymentPayload(input: {
  required: PaymentRequired;
  requirements: PaymentRequirements;
  keys: ClientKeys;
  rpc?: EdgenetRpc;
  resourceUrl?: string;
  /** `fulfillmentKey` of your own unlock key. An order that delivers to any other key is refused. */
  fulfillmentKey?: string;
  /** Called with the exact transaction before it is signed. If it throws, nothing is signed. */
  beforeEdgenetSign?: (request: EdgenetSignRequest) => Promise<void> | void;
}): Promise<PaymentPayload> {
  const { requirements } = input;
  if (requirements.network === NETWORK_MAINNET_BRIDGE) {
    // Real money, from a wallet these keys don't include.
    throw new Error("The server asks for a real Mainnet payment. Use bridgeFetch to make one");
  }

  const { network } = requirements;
  if (network !== NETWORK_EDGENET_PQ && network !== NETWORK_LOCAL_SIM) {
    throw new Error(`Unsupported payment network ${requirements.network}`);
  }

  // All of these throw on terms that don't add up, before anything is signed.
  usableOffers([requirements]);
  const { payTo, splits } = paymentRecipients(requirements);
  orderFromTerms(requirements);
  assertOwnFulfillment(requirements, input.fulfillmentKey);

  const extra = requirements.extra ?? {};
  const { feePayer, feePayerPublicKey, feePayerBump } = extra;
  if (!feePayer || typeof feePayer !== "string") throw new Error("Payment requirements are missing extra.feePayer");
  if (!feePayerPublicKey || typeof feePayerPublicKey !== "string" || typeof feePayerBump !== "number") {
    throw new Error("Payment requirements are missing extra.feePayerPublicKey and extra.feePayerBump");
  }

  let blockhash = typeof extra.recentBlockhash === "string" ? extra.recentBlockhash : "";
  if (!blockhash) {
    if (network === NETWORK_LOCAL_SIM && !input.rpc) throw new Error("Payment requirements are missing extra.recentBlockhash");
    const rpc = input.rpc ?? new EdgenetRpc();
    blockhash = (await rpc.getLatestBlockhash()).blockhash;
  }

  const built = buildDualSignedPaymentMessage({
    feePayer: addressBytes(feePayer),
    payer: input.keys.agent.address,
    payTo: addressBytes(payTo),
    lamports: BigInt(requirements.amount),
    splits: splits?.map((share) => ({ payTo: addressBytes(share.payTo), lamports: BigInt(share.amount) })),
    recentBlockhash: blockhash,
  });

  const feeSigner: TxV2Signer = {
    publicKey: base64ToBytes(feePayerPublicKey),
    bump: feePayerBump,
    address: addressBytes(feePayer),
  };
  const unsigned = serializeTransactionV2(
    built.message,
    unsignedTypedSignatures([feeSigner, input.keys.agent]),
  );
  await input.beforeEdgenetSign?.({
    network,
    feePayer,
    payer: base58Encode(input.keys.agent.address),
    payTo,
    amount: String(requirements.amount),
    ...(splits !== undefined && { splits: structuredClone(splits) }),
    recentBlockhash: blockhash,
    message: built.message.slice(),
    transaction: computeTransactionId(unsigned),
  });
  const signed = attachSignature(unsigned, 1, input.keys.agent);

  return {
    x402Version: X402_VERSION,
    resource: input.required.resource,
    accepted: requirements,
    payload: {
      mode: network,
      transaction: bytesToBase64(signed),
      payer: base58Encode(input.keys.agent.address),
      feePayer,
    },
  };
}
