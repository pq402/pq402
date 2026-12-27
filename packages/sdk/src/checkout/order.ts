import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from "../bytes.js";
import { canonicalBytes, canonicalJson } from "../bridge/canonical.js";
import { NETWORK_EDGENET_PQ, NETWORK_MAINNET_BRIDGE } from "../constants.js";
import { sha256Hash } from "../crypto/hash.js";
import type { PaymentRequirements } from "../x402/types.js";
import { isPaymentAmount, isSplitOf, paymentRecipients } from "./splits.js";
import type { CheckoutLineItem, CheckoutOrder, CustomerDetails } from "./types.js";

const ORDER_DOMAIN = "pq402-checkout-order-v1";
const CUSTOMER_DOMAIN = "pq402-checkout-customer-v1";
const MAX_LINE_ITEMS = 20;

/** The format of an order digest, a review digest and a commitment: 64 lowercase hex characters. */
export function isDigest(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

type Rule = (value: unknown) => boolean;
const text: Rule = (value) => typeof value === "string";
const digestOrNull: Rule = (value) => value === null || isDigest(value);
/** Zero is allowed. */
const isSum = (value: unknown): value is string => value === "0" || isPaymentAmount(value);

const LINE_ITEM: Record<keyof CheckoutLineItem, Rule> = {
  description: text,
  quantity: (value) => Number.isSafeInteger(value) && (value as number) > 0,
  unitAmount: isSum,
};
type FulfillmentField = "fulfillmentKey" | "fulfillmentCommitment";
const ORDER: Record<Exclude<keyof CheckoutOrder, FulfillmentField>, Rule> = {
  v: (value) => value === 1,
  checkoutId: text,
  mode: (value) => value === "product" || value === "invoice" || value === "agent-credits",
  merchantName: text,
  title: text,
  invoiceNumber: (value) => value === null || text(value),
  lineItems: (value) => Array.isArray(value) && value.length > 0 && value.length <= MAX_LINE_ITEMS && value.every((item) => matches(item, LINE_ITEM)),
  subtotal: isPaymentAmount,
  discount: isSum,
  total: isPaymentAmount,
  network: (value) => value === NETWORK_MAINNET_BRIDGE || value === NETWORK_EDGENET_PQ,
  asset: (value) => value === "SOL" || value === "USDC",
  payTo: text,
  splits: (value) => value === null || Array.isArray(value),
  customerCommitment: digestOrNull,
  creditSessionId: digestOrNull,
};
/** Both or neither, so orders without instant access are the same bytes as before. */
const WITH_FULFILLMENT: Record<keyof CheckoutOrder, Rule> = { ...ORDER, fulfillmentKey: isDigest, fulfillmentCommitment: isDigest };

function matches(value: unknown, rules: Record<string, Rule>): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const names = Object.keys(rules);
  return Object.keys(value).length === names.length && names.every((name) => Object.hasOwn(value, name) && rules[name]!((value as Record<string, unknown>)[name]));
}

/** Takes untrusted JSON. True only if every field is there, no other one is, and the sums and the split are right. */
export function isCheckoutOrder(value: unknown): value is CheckoutOrder {
  if (!matches(value, ORDER) && !matches(value, WITH_FULFILLMENT)) return false;
  const order = value as CheckoutOrder;
  const subtotal = order.lineItems.reduce((sum, item) => sum + BigInt(item.unitAmount) * BigInt(item.quantity), 0n);
  if (subtotal !== BigInt(order.subtotal) || subtotal - BigInt(order.discount) !== BigInt(order.total)) return false;
  return order.splits === null || (isSplitOf(order.splits, order.total) && order.splits[0]!.payTo === order.payTo);
}

/**
 * SHA-256 of a domain, a zero byte and the order's canonical JSON, as hex. It is `order` in the receipt, so a receipt
 * proves every line. Throws if this isn't a complete order.
 */
export function orderDigest(order: CheckoutOrder): string {
  if (!isCheckoutOrder(order)) throw new Error("This is not a complete PQ402 checkout order");
  return bytesToHex(sha256Hash(canonicalBytes(ORDER_DOMAIN, order)));
}

/**
 * The order that payment terms name, as its digest, computed again from the document in them. Undefined if they name
 * none. Throws if the document and the terms don't agree, so that nothing is signed for another order than the one shown.
 */
export function orderFromTerms(terms: PaymentRequirements): string | undefined {
  const { order, orderDigest: named } = terms.extra ?? {};
  if (order === undefined && named === undefined) return undefined;
  if (!isCheckoutOrder(order) || orderDigest(order) !== named) throw new Error("The order doesn't match its digest, so nothing was signed");
  const { payTo, splits } = paymentRecipients(terms);
  const same =
    order.total === terms.amount &&
    order.asset === terms.asset &&
    order.network === terms.network &&
    order.payTo === payTo &&
    canonicalJson(order.splits) === canonicalJson(splits ?? null);
  if (!same) throw new Error("The order doesn't match the payment terms, so nothing was signed");
  return named as string;
}

/**
 * Throws if the order delivers to a key that isn't the buyer's own. Otherwise a server in between could have someone else
 * pay for what it gets. Without a key, every order with instant access is refused.
 */
export function assertOwnFulfillment(terms: PaymentRequirements, fulfillmentKey?: string): void {
  const order = terms.extra?.order as CheckoutOrder | undefined;
  if (order && order.fulfillmentKey !== fulfillmentKey) throw new Error("The order doesn't deliver to your own unlock key, so nothing was signed. Pay it with payCheckout");
}

/**
 * SHA-256 over a domain, a zero byte, 32 random salt bytes and the details' canonical JSON, as hex. The order holds
 * only this, so the public receipt says nothing about the customer. Whoever has the salt can prove the details.
 */
export function customerCommitment(details: CustomerDetails & { orderId?: string }, salt: Uint8Array | string): string {
  const bytes = typeof salt === "string" ? (isDigest(salt) ? hexToBytes(salt) : new Uint8Array()) : salt;
  if (bytes.length !== 32) throw new Error("The salt must be 32 bytes, or 64 lowercase hex characters");
  return bytesToHex(sha256Hash(concatBytes(utf8ToBytes(`${CUSTOMER_DOMAIN}\0`), bytes, utf8ToBytes(canonicalJson(details)))));
}
