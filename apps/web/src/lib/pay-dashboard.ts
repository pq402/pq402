import { type CheckoutReceipt, type CustomerDetails, type MerchantPayment, type PublicCheckout, type SignedSessionOpen } from '@pq402xyz/sdk';
import { knownAccount, publicCheckout } from './pay-checkout';
import { invalid, orElse, storeDown } from './pay-refusal';
import { parse, type CheckoutRecord, type OrderLock, type PaymentRecord, type StoredCustomer } from './pay-records';
import { PAY_KEEP, PAY_LIMITS } from './pay-rules';
import { lockKey } from './pay-settle';
import { newest, payKeys, read, sizes, touch, type Scored } from './pay-store';

const PAGE = PAY_LIMITS.page;
/** Where each list goes on: `-` once it has ended. */
type Cursor = Array<number | null | 'end'>;

function readCursor(text: string | null, lists: number): Cursor {
  if (text === null) return Array.from({ length: lists }, () => null);
  const parts = text.split('.');
  if (parts.length !== lists || !parts.every((part) => /^(-|0|[1-9][0-9]{0,15})$/.test(part))) throw invalid('invalid_cursor', 'The cursor is malformed.');
  return parts.map((part) => (part === '-' ? 'end' : Number(part) || null));
}
async function pages(keys: string[], cursor: Cursor): Promise<{ lists: Scored[][]; nextCursor: string | null }> {
  const lists = await Promise.all(keys.map(async (key, i) => (cursor[i] === 'end' ? [] : newest(key, cursor[i] as number | null, PAGE + 1))));
  const next = lists.map((list) => (list.length > PAGE ? String(list[PAGE - 1]!.score) : '-'));
  return { lists: lists.map((list) => list.slice(0, PAGE)), nextCursor: next.every((part) => part === '-') ? null : next.join('.') };
}
const records = async <T>(keys: string[]) => (await read(keys)).map((text) => parse<T>(text)?.value ?? null);
const present = <T>(value: T | null): value is T => value !== null;

type Payment = MerchantPayment & {
  /** `agent-credits` only: what the seller's server needs to accept vouchers. */
  credit: SignedSessionOpen | null;
};
export interface MerchantView {
  ok: true; view: 'merchant';
  links: Array<PublicCheckout & { paidCount: number; webhook: boolean }>;
  sessions: Array<PublicCheckout & { orderId: string | null; paidCount: number; webhook: boolean }>;
  payments: Payment[];
  nextCursor: string | null;
}

export async function merchantView(token: string | null, cursorText: string | null, origin: string): Promise<MerchantView> {
  const account = await knownAccount(token);
  const cursor = readCursor(cursorText, 3);
  return orElse((async () => {
    const kinds = ['links', 'sessions', 'payments'] as const;
    const { lists, nextCursor } = await pages(kinds.map((kind) => payKeys.accountIndex(account, kind)), cursor);
    const [linkIds, sessionIds, paymentIds] = lists.map((list) => list.map(({ member }) => member)) as [string[], string[], string[]];
    const ids = [...linkIds, ...sessionIds];
    const [checkouts, counts, receipts, payments, customers] = await Promise.all([
      records<CheckoutRecord>(ids.map(payKeys.checkout)), sizes(ids.map(payKeys.paidIndex)), records<CheckoutReceipt>(paymentIds.map(payKeys.receipt)), records<PaymentRecord>(paymentIds.map(payKeys.payment)),
      records<StoredCustomer>(paymentIds.map(payKeys.customer)),
    ]);
    const lockKeys = checkouts.map((record) => record && lockKey(record));
    const locks = await records<OrderLock>(lockKeys.filter(present));
    const lockOf = (index: number) => { const at = lockKeys.slice(0, index).filter(present).length; const lock = lockKeys[index] ? locks[at] : null; return lock ? { value: lock, text: '' } : null; };
    // The other lists keep their lengths, so what has expired is only left out here.
    const views = checkouts.map((record, i) => record && { ...publicCheckout({ value: record, lock: lockOf(i) }, origin), orderId: record.orderId, paidCount: counts[i]!, webhook: record.terms.webhookUrl !== null });
    await Promise.all([payKeys.account(account), ...kinds.map((kind) => payKeys.accountIndex(account, kind))].map((key) => touch(key, PAY_KEEP.unpaidLink))).catch(() => undefined);
    return {
      ok: true as const, view: 'merchant' as const,
      links: views.slice(0, linkIds.length).filter(present).map(({ orderId: _, ...link }) => link),
      sessions: views.slice(linkIds.length).filter(present),
      payments: payments.flatMap((payment, i) => {
        const receipt = receipts[i];
        if (!payment || !receipt || payment.account !== account) return [];
        const { fields } = receipt.receipt;
        const stored = customers[i];
        const customer: (CustomerDetails & { salt: string }) | null = stored ? { ...stored.details, salt: stored.salt } : null;
        return [{
          id: payment.id, checkoutId: payment.checkoutId, settledAt: payment.settledAt, amount: fields.amount, asset: receipt.order.asset, network: receipt.order.network, payer: fields.payer, transaction: fields.transaction,
          orderId: payment.orderId, customer, duplicate: payment.duplicate, webhook: payment.webhook, credit: payment.credit,
        }];
      }),
      nextCursor,
    };
  })(), storeDown);
}

const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** Built field by field from what is on-chain or on the hosted page anyway. Anyone can ask for any wallet. */
export async function publicView(wallet: string, cursorText: string | null) {
  if (!WALLET.test(wallet)) throw invalid('invalid_wallet', 'wallet must be a Solana address.');
  const cursor = readCursor(cursorText, 2);
  return orElse((async () => {
    const { lists, nextCursor } = await pages([payKeys.walletIndex(wallet, 'links'), payKeys.walletIndex(wallet, 'payments')], cursor);
    const [links, receipts] = await Promise.all([
      records<CheckoutRecord>(lists[0]!.map(({ member }) => payKeys.checkout(member))), records<CheckoutReceipt>(lists[1]!.map(({ member }) => payKeys.receipt(member))),
    ]);
    return {
      ok: true as const, view: 'public' as const,
      links: links.filter(present).filter(({ kind, terms }) => kind === 'link' && terms.mode !== 'invoice').map(({ id, paused, terms }) => ({
        id, title: terms.title, mode: terms.mode, status: paused ? ('paused' as const) : ('active' as const), asset: terms.asset, network: terms.network, subtotal: terms.subtotal,
      })),
      payments: receipts.filter(present).map(({ order, receipt: { fields } }) => ({
        amount: fields.amount, asset: order.asset, network: order.network, payer: fields.payer, transaction: fields.transaction, settledAt: fields.settledAt,
      })),
      nextCursor,
    };
  })(), storeDown);
}
