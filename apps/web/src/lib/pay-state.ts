import type { CheckoutSessionStatus, PaymentLinkStatus } from '@pq402xyz/sdk';
import type { CheckoutRecord, LiveAttempt, OrderLock } from './pay-records';
import { PayRefusal } from './pay-refusal';

/**
 * The rules of a checkout's state. Pure: they decide, and the store writes the decision only if nothing has changed since.
 * `lock` is the record of the seller's own order, for sessions that have one.
 */
export function statusOf(record: CheckoutRecord, lock: OrderLock | null, now = Date.now()): PaymentLinkStatus | CheckoutSessionStatus {
  if (record.kind === 'link') return record.paused ? 'paused' : 'active';
  if (record.paid !== null || (lock && lock.paid !== null)) return 'paid';
  if (record.replacedBy !== null) return 'replaced';
  if (record.live !== null) return 'processing';
  return Date.parse(record.expiresAt!) <= now ? 'expired' : 'open';
}
export const receiptOf = (record: CheckoutRecord, lock: OrderLock | null) => record.paid ?? lock?.paid ?? null;

const REFUSALS = {
  paused: [410, 'link_paused', 'The seller has paused this link.'],
  expired: [410, 'checkout_expired', 'This checkout has expired.'],
  replaced: [410, 'checkout_replaced', 'The seller has replaced this checkout with a newer one.'],
  paid: [409, 'order_already_paid', 'This order is already paid.'],
  processing: [409, 'payment_processing', 'Another payment for this checkout is on its way. If it doesn’t land, you can pay in a minute or two.'],
} as const;
export function refusalFor(status: ReturnType<typeof statusOf>): PayRefusal | null {
  if (status === 'active' || status === 'open') return null;
  const [http, code, message] = REFUSALS[status];
  return new PayRefusal(http, code, message);
}

export const sameAttempt = (a: LiveAttempt | null, b: LiveAttempt) => a?.kind === b.kind && a.id === b.id;

/** What a payment that has landed changes. The money has moved, so there is no refusal here, only the question whether the order was still to be paid here. */
export function settleCheckout(record: CheckoutRecord, lock: OrderLock | null, attempts: LiveAttempt[], receiptId: string): { record: CheckoutRecord; lock: OrderLock | null; duplicate: boolean } {
  if (record.kind === 'link') return { record, lock, duplicate: false };
  const live = record.live && attempts.some((attempt) => sameAttempt(record.live, attempt)) ? null : record.live;
  if (record.paid !== null || (lock && lock.paid !== null)) return { record: { ...record, live }, lock, duplicate: true };
  // Its price may be an old one. So the order stays open for the newer session, and the seller is told to send this money back.
  if (record.replacedBy !== null) return { record: { ...record, live, paid: receiptId }, lock, duplicate: true };
  return { record: { ...record, live, paid: receiptId }, lock: lock && { ...lock, paid: receiptId }, duplicate: false };
}
/** An attempt that can't land any more makes room for the next one. */
export const freeCheckout = (record: CheckoutRecord, attempt: LiveAttempt): CheckoutRecord => (sameAttempt(record.live, attempt) ? { ...record, live: null } : record);
