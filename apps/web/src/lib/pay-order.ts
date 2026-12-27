import {
  customerCommitment, orderDigest, sessionIdOf, splitAmounts,
  type CheckoutOrder, type PromoCodeInput, type SignedSessionOpen,
} from '@pq402xyz/sdk';
import type { CheckoutRecord, StoredCustomer } from './pay-records';

/** What the order says about instant access: who can open it, and what is in it. */
export interface OrderKeys { fulfillmentKey: string; fulfillmentCommitment: string }

/** Rounded down, in whole units, so a percentage is never more than the seller promised. */
export function discountOf(subtotal: bigint, { percentBps, amountOff }: PromoCodeInput): bigint {
  return percentBps !== undefined ? (subtotal * BigInt(percentBps)) / 10_000n : BigInt(amountOff!);
}

/** The exact order, priced by the server alone. Pure: the same input always gives the same order. */
export function buildOrder({ id, terms, orderId, salt }: CheckoutRecord, { promo, customer, credit, keys }: { promo?: PromoCodeInput; customer?: StoredCustomer | null; credit?: SignedSessionOpen | null; keys?: OrderKeys } = {}): CheckoutOrder {
  const discount = promo ? discountOf(BigInt(terms.subtotal), promo) : 0n;
  const total = BigInt(terms.subtotal) - discount;
  if (total < 1n) throw new Error('A checkout can’t be free');
  // The seller's own order ID is private, so it is only in the commitment.
  const details = { ...customer?.details, ...(orderId !== null && { orderId }) };
  return {
    v: 1, checkoutId: id, mode: terms.mode, merchantName: terms.merchantName, title: terms.title, invoiceNumber: terms.invoiceNumber, lineItems: terms.lineItems,
    subtotal: terms.subtotal, discount: String(discount), total: String(total), network: terms.network, asset: terms.asset, payTo: terms.payTo,
    splits: terms.splits ? splitAmounts(total, terms.splits) : null,
    customerCommitment: Object.keys(details).length > 0 ? customerCommitment(details, customer?.salt ?? salt!) : null,
    creditSessionId: credit ? sessionIdOf(credit.fields) : null,
    ...keys,
  };
}
export { orderDigest };
