import { base64ToBytes, bytesToBase64 } from "../bytes.js";
import { verifyDeliveryReceipt, type DeliveryReceiptFields, type SignedDeliveryReceipt } from "../bridge/receipt.js";
import { decodeReceiptKey, HOSTED_RECEIPT_KEY, receiptKeyFingerprint } from "../bridge/trust.js";
import { isDigest, orderDigest } from "../checkout/order.js";
import { verifyCheckoutReceipt } from "../checkout/receipt.js";
import { isPaymentAmount } from "../checkout/splits.js";
import type { CheckoutOrder, SplitPayment } from "../checkout/types.js";
import { decodeHeaderJson } from "../x402/codec.js";

/** A receipt is about 7.5 KB as JSON. One with a long order, or inside an API answer, is longer. */
const MAX_RECEIPT_CHARS = 100_000;
/** How far a facilitator's clock may be ahead. */
const CLOCK_SKEW_MS = 60_000;

export interface VerifyReceiptOptions {
  /**
   * Who may have signed: ML-DSA-65 public keys, as bytes or base64, or their fingerprints (see `receiptKeyFingerprint`).
   * Replaces the default, which is the published key of PQ402's hosted facilitator, `HOSTED_RECEIPT_KEY`.
   */
  trustedKeys?: Uint8Array | string | ReadonlyArray<Uint8Array | string>;
  /** The payment may have settled at most this long ago. */
  maxAgeSeconds?: number;
  network?: string;
  asset?: string;
  /** This address has to be paid. With a split payment, `minAmount` and `amount` then count only its share. */
  payTo?: string;
  /** In the asset's smallest unit. */
  minAmount?: bigint | number | string;
  amount?: bigint | number | string;
  /** The exact URL that was paid for, or a list of them. Set `payTo` and an amount too: whoever paid chose the URL. */
  resource?: string | readonly string[];
  /** A checkout order, whose recipients and total are then compared too. Or only its digest, together with `payTo` and an amount. */
  order?: CheckoutOrder | string;
  /** A checkout's ID. Needs the order document next to the receipt, as PQ402 Pay returns it, and `payTo` and an amount. */
  checkoutId?: string;
  /** The moment to check the age at, in milliseconds. The default is now. */
  at?: number;
}

export type ReceiptProblem =
  | "receipt_too_large"
  | "invalid_receipt"
  | "invalid_receipt_signature"
  | "receipt_hash_mismatch"
  | "facilitator_key_mismatch"
  | "invalid_order"
  | "order_mismatch"
  | "order_required"
  | "payment_mismatch"
  | "network_mismatch"
  | "asset_mismatch"
  | "pay_to_mismatch"
  | "insufficient_amount"
  | "amount_mismatch"
  | "resource_mismatch"
  | "checkout_mismatch"
  | "receipt_too_old"
  | "receipt_in_future";

export type ReceiptVerification =
  | {
      valid: true;
      /** A copy that holds exactly what was checked. Use this one, not the input. */
      receipt: SignedDeliveryReceipt;
      /** The order it was given with, if any. Every line of it is proven. */
      order?: CheckoutOrder;
      signatureValid: true;
      signerTrusted: true;
      /** Fingerprint of the signing key. */
      signer: string;
    }
  | { valid: false; reason: ReceiptProblem; signatureValid: boolean; signerTrusted: boolean; signer: string | null };

const OPTIONS: Record<keyof VerifyReceiptOptions, true> = {
  trustedKeys: true, maxAgeSeconds: true, network: true, asset: true, payTo: true, minAmount: true, amount: true, resource: true, order: true, checkoutId: true, at: true,
};

/**
 * Checks a receipt offline, with no network call: the ML-DSA-65 signature, the hash, who signed it, and what you require of
 * the payment. Takes untrusted input: any receipt that PQ402 issues, from Edgenet, Mainnet Bridge or a checkout, as an
 * object, JSON or the base64 of the `X-PQ402-RECEIPT` header, alone or in an answer that has it as `receipt`.
 *
 * **Receipts are public, so a valid one doesn't show who sent it.** To let a payer in, use `requireReceipt`.
 *
 * Throws only if the options are wrong. An option that is `undefined` is wrong too, so a missing setting can't switch a check off.
 */
export function verifyReceipt(input: unknown, options: VerifyReceiptOptions = {}): ReceiptVerification {
  for (const [name, value] of Object.entries(options)) {
    if (!Object.hasOwn(OPTIONS, name)) throw new Error(`verifyReceipt has no option ${name}`);
    if (value === undefined) throw new Error(`verifyReceipt: ${name} is undefined. Leave it out, or give it a value`);
  }
  const trusted = fingerprints(options.trustedKeys ?? HOSTED_RECEIPT_KEY);
  const constraints = readConstraints(options);

  let signatureValid = false;
  let signerTrusted = false;
  let signer: string | null = null;
  const fail = (reason: ReceiptProblem): ReceiptVerification => ({ valid: false, reason, signatureValid, signerTrusted, signer });

  const given = readReceipt(input);
  if (typeof given === "string") return fail(given);
  const { receipt, order } = given;
  signer = receiptKeyFingerprint(receipt.publicKey);
  const checked = verifyDeliveryReceipt(receipt);
  // The hash is compared only after the signature has passed.
  signatureValid = checked.valid || checked.reason === "receipt_hash_mismatch";
  if (!checked.valid) return fail(checked.reason as ReceiptProblem);
  if (given.id !== undefined && given.id !== receipt.hash) return fail("receipt_hash_mismatch");
  signerTrusted = trusted.includes(signer);
  if (!signerTrusted) return fail("facilitator_key_mismatch");
  for (const document of [order, options.order]) {
    if (typeof document !== "object") continue;
    const bound = verifyCheckoutReceipt({ order: document, receipt }, receipt.publicKey);
    if (!bound.valid) return fail(bound.reason);
  }
  const problem = constraints(receipt.fields, order as CheckoutOrder | undefined);
  if (problem) return fail(problem);
  return { valid: true, receipt, ...(order !== undefined && { order: order as CheckoutOrder }), signatureValid: true, signerTrusted: true, signer };
}

function fingerprints(keys: NonNullable<VerifyReceiptOptions["trustedKeys"]>): string[] {
  const list = typeof keys === "string" || keys instanceof Uint8Array ? [keys] : keys;
  if (!list.length) throw new Error("trustedKeys is empty, so no receipt could pass");
  return list.map((key) => {
    if (isDigest(key)) return key;
    const bytes = decodeReceiptKey(typeof key === "string" ? key : bytesToBase64(key));
    if (!bytes) throw new Error("trustedKeys must hold ML-DSA-65 public keys or their fingerprints");
    return receiptKeyFingerprint(bytes);
  });
}

function readConstraints(options: VerifyReceiptOptions) {
  const { maxAgeSeconds, network, asset, payTo, resource, checkoutId, at = Date.now() } = options;
  const whole = (name: "minAmount" | "amount") => {
    const text = String(options[name]);
    if (options[name] !== undefined && !/^[0-9]{1,20}$/.test(text)) throw new Error(`${name} must be a whole number in the asset's smallest unit`);
    return options[name] === undefined ? null : BigInt(text);
  };
  const minAmount = whole("minAmount");
  const amount = whole("amount");
  if (maxAgeSeconds !== undefined && !(maxAgeSeconds > 0)) throw new Error("maxAgeSeconds must be above zero");
  // Anyone can have a payment of their own settled with any order digest in it. Who was paid, and how much, is what counts.
  const named = checkoutId !== undefined ? "checkoutId" : typeof options.order === "string" ? "an order digest" : null;
  if (named && (payTo === undefined || (minAmount === null && amount === null))) throw new Error(`With ${named}, also give payTo and minAmount or amount`);
  const order = options.order === undefined || typeof options.order === "string" ? options.order : orderDigest(options.order);
  if (order !== undefined && !isDigest(order)) throw new Error("order must be a checkout order or its digest");

  return (fields: DeliveryReceiptFields, document?: CheckoutOrder): ReceiptProblem | null => {
    if (network !== undefined && fields.network !== network) return "network_mismatch";
    if (asset !== undefined && fields.asset !== asset) return "asset_mismatch";
    const paid = payTo === undefined ? BigInt(fields.amount) : receivedBy(payTo, fields);
    if (paid === null) return "pay_to_mismatch";
    if (minAmount !== null && paid < minAmount) return "insufficient_amount";
    if (amount !== null && paid !== amount) return "amount_mismatch";
    if (resource !== undefined && !(typeof resource === "string" ? [resource] : resource).includes(fields.resource)) return "resource_mismatch";
    if (order !== undefined && fields.order !== order) return "order_mismatch";
    if (checkoutId !== undefined && !document) return "order_required";
    if (checkoutId !== undefined && document!.checkoutId !== checkoutId) return "checkout_mismatch";
    if (maxAgeSeconds !== undefined) {
      const age = at - Date.parse(fields.settledAt);
      if (!(age <= maxAgeSeconds * 1000)) return "receipt_too_old";
      if (age < -CLOCK_SKEW_MS) return "receipt_in_future";
    }
    return null;
  };
}

/** `amount` is the total of a split, and `payTo` only its first recipient, who may have got next to nothing. */
function receivedBy(address: string, { payTo, amount, splits }: DeliveryReceiptFields): bigint | null {
  if (splits === undefined) return payTo === address ? BigInt(amount) : null;
  const shares = (Array.isArray(splits) ? (splits as Array<SplitPayment | null>) : []).filter((share) => share?.payTo === address && isPaymentAmount(share.amount));
  return shares.length ? shares.reduce((sum, share) => sum + BigInt(share!.amount), 0n) : null;
}

const FIELDS = ["mode", "network", "transaction", "payer", "payTo", "amount", "asset", "resource", "settledAt"] as const;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** One accepted spelling, so the same receipt can't be written in two ways. */
const isStandardBase64 = (value: unknown) => typeof value === "string" && bytesToBase64(base64ToBytes(value)) === value;

interface GivenReceipt {
  receipt: SignedDeliveryReceipt;
  order?: unknown;
  id?: unknown;
}

function readReceipt(input: unknown): GivenReceipt | "receipt_too_large" | "invalid_receipt" {
  try {
    let value: unknown;
    if (typeof input === "string") {
      const text = input.trim();
      if (text.length > MAX_RECEIPT_CHARS) return "receipt_too_large";
      value = text.startsWith("{") ? parseOnce(text) : decodeHeaderJson(text);
    } else {
      // A copy as plain data: what isn't in the JSON, such as an inherited field, isn't signed either.
      const text = JSON.stringify(input);
      if (text.length > MAX_RECEIPT_CHARS) return "receipt_too_large";
      value = JSON.parse(text);
    }
    if (!isObject(value)) return "invalid_receipt";
    const inside = isObject(value.receipt) ? value.receipt : value;
    const { fields, signature, publicKey, hash } = inside as unknown as SignedDeliveryReceipt;
    const complete =
      isObject(fields) &&
      FIELDS.every((name) => typeof fields[name] === "string") &&
      /^[0-9]{1,20}$/.test(fields.amount) &&
      isDigest(hash) &&
      isStandardBase64(signature) &&
      isStandardBase64(publicKey) &&
      decodeReceiptKey(publicKey);
    if (!complete) return "invalid_receipt";
    const receipt = { fields, signature, publicKey, hash };
    // Other answers may have an `order` or `id` of their own. Only PQ402 Pay's record has an order document.
    return inside !== value && isObject(value.order) ? { receipt, order: value.order, id: value.id } : { receipt };
  } catch {
    return "invalid_receipt";
  }
}

/** JSON.parse, but a name that comes twice in an object is refused: a reader could see one value while the other is checked. */
function parseOnce(text: string): unknown {
  const value: unknown = JSON.parse(text);
  const open: Array<Set<string>> = [];
  for (const [, string, colon, bracket] of text.matchAll(/("[^"\\]*(?:\\.[^"\\]*)*")\s*(:?)|([{}[\]])/g)) {
    if (bracket === "{" || bracket === "[") open.push(new Set());
    else if (bracket) open.pop();
    else if (colon) {
      const name = JSON.parse(string!) as string;
      const names = open.at(-1)!;
      if (names.has(name)) throw new Error("A name comes twice");
      names.add(name);
    }
  }
  return value;
}
