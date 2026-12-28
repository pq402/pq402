import type { CheckoutMode, CheckoutNetwork, CheckoutAsset, CheckoutReceipt, FulfillmentInput, MerchantPayment, PaymentLinkStatus, PublicCheckout, WebhookDelivery } from '@pq402xyz/sdk';
import type { ExportRow } from './pay-export';
import { loadChecker, localReceiptKey } from './pay-receipt-client';

export type MerchantLink = PublicCheckout & { paidCount: number; webhook: boolean };
export type MerchantSession = MerchantLink & { orderId: string | null };
export type MerchantPage = { view: 'merchant'; links: MerchantLink[]; sessions: MerchantSession[]; payments: MerchantPayment[]; nextCursor: string | null };
export type PublicLink = { id: string; title: string; mode: CheckoutMode; status: PaymentLinkStatus; asset: CheckoutAsset; network: CheckoutNetwork; subtotal: string };
export type PublicPayment = { amount: string; asset: CheckoutAsset; network: CheckoutNetwork; payer: string; transaction: string; settledAt: string };
export type PublicPage = { view: 'public'; links: PublicLink[]; payments: PublicPayment[]; nextCursor: string | null };
export type DashboardPage = MerchantPage | PublicPage;
/** The token is a secret. It is only ever sent as a header, and never put in an address, a log, a title or a file. */
export type Access = { kind: 'token'; token: string } | { kind: 'wallet'; wallet: string };

export const isMerchantToken = (value: string) => /^pqm_[A-Za-z0-9_-]{43}$/.test(value);
export const isWalletAddress = (value: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);

/** `status` is 0 if there was no answer. */
export class DashboardError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfter = 0) { super(message); }
}

async function call<T>(path: string, token: string | null, body?: unknown): Promise<T> {
  let response: Response, answer: unknown;
  try {
    response = await fetch(`/api/v1/${path.startsWith('checkout/') ? '' : 'pay/'}${path}`, {
      method: body === undefined ? 'GET' : 'POST', cache: 'no-store', credentials: 'omit',
      headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body !== undefined && { 'Content-Type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  } catch { throw new DashboardError('Couldn’t reach PQ402. Check your connection and try again.', 0); }
  try { answer = await response.json(); } catch { answer = null; }
  const { ok, message } = (answer ?? {}) as { ok?: boolean; message?: unknown };
  if (response.ok && ok) return answer as T;
  const wait = Number(response.headers.get('Retry-After')) || 0;
  if (response.status === 429) throw new DashboardError(`Too many requests. Try again in ${wait || 60} seconds.`, 429, wait || 60);
  if (response.status === 401) throw new DashboardError('PQ402 doesn’t know this merchant token. Check that you copied all of it.', 401);
  throw new DashboardError(typeof message === 'string' ? message : 'PQ402 couldn’t complete the request. Try again.', response.status);
}

export function loadPage(access: Access, cursor: string | null = null): Promise<DashboardPage> {
  const query = new URLSearchParams();
  if (access.kind === 'wallet') query.set('wallet', access.wallet);
  if (cursor) query.set('cursor', cursor);
  return call(`dashboard${query.size ? `?${query}` : ''}`, access.kind === 'token' ? access.token : null);
}
export const setLinkStatus = (token: string, id: string, status: PaymentLinkStatus) =>
  call<{ link: PublicCheckout }>(`links/${encodeURIComponent(id)}`, token, { status }).then(({ link }) => link);
/** Null removes it. */
export const setFulfillment = (token: string, id: string, fulfillment: FulfillmentInput | null) =>
  call<{ link?: PublicCheckout; session?: PublicCheckout }>(id.startsWith('pl_') ? `links/${encodeURIComponent(id)}` : `checkout/sessions/${encodeURIComponent(id)}`, token, { fulfillment }).then(({ link, session }) => (link ?? session)!);
export const retryWebhook = (token: string, paymentId: string) =>
  call<{ webhook: WebhookDelivery }>('webhooks/retry', token, { paymentId }).then(({ webhook }) => webhook);
export const loadReceipt = (id: string) => call<CheckoutReceipt>(`receipts/${encodeURIComponent(id)}`, null).then(({ id: receiptId, order, receipt }) => ({ id: receiptId, order, receipt }));

/** Adds a page to what is on screen. A payment that moved between pages while someone was reading isn't listed twice. */
export function mergePages<T extends DashboardPage>(shown: T, next: T): T {
  const add = <Item>(a: Item[], b: Item[], key: (item: Item) => string) => { const known = new Set(a.map(key)); return [...a, ...b.filter((item) => !known.has(key(item)))]; };
  const id = (item: { id: string }) => item.id;
  if (shown.view === 'merchant' && next.view === 'merchant') {
    return { ...next, links: add(shown.links, next.links, id), sessions: add(shown.sessions, next.sessions, id), payments: add(shown.payments, next.payments, id) } as T;
  }
  const a = shown as PublicPage, b = next as PublicPage;
  return { ...b, links: add(a.links, b.links, id), payments: add(a.payments, b.payments, (item) => item.transaction) } as T;
}

const wait = (seconds: number) => new Promise((resolve) => { setTimeout(resolve, seconds * 1000); });
/** The export may be long, so it waits when it is told to, instead of leaving payments out. */
async function patiently<T>(work: () => Promise<T>): Promise<T> {
  for (let tries = 0; ; tries++) {
    try { return await work(); } catch (error) {
      if (!(error instanceof DashboardError) || error.status !== 429 || tries >= 3) throw error;
      await wait(error.retryAfter);
    }
  }
}

/** Reads every payment, then every receipt, and checks each receipt here. A receipt that can't be loaded is null in its row. */
export async function collectPayments(token: string, progress: (done: number, total: number | null) => void): Promise<ExportRow[]> {
  let page = (await patiently(() => loadPage({ kind: 'token', token }))) as MerchantPage;
  while (page.nextCursor) {
    progress(page.payments.length, null);
    const { nextCursor } = page;
    page = mergePages(page, (await patiently(() => loadPage({ kind: 'token', token }, nextCursor))) as MerchantPage);
    if (page.nextCursor === nextCursor) throw new DashboardError('The export didn’t finish, so no file was saved. Try again.', 500);
  }
  const { payments } = page;
  const [checker, localKey] = await Promise.all([loadChecker(), localReceiptKey()]);
  const rows: ExportRow[] = payments.map((payment) => ({ payment, proof: null }));
  let next = 0, done = 0;
  const worker = async () => {
    while (next < rows.length) {
      const row = rows[next++]!;
      try {
        const receipt = await patiently(() => loadReceipt(row.payment.id));
        row.proof = { receipt, status: checker.checkCheckoutReceipt(receipt, { id: row.payment.id, localKey }).status };
      } catch { /* The row says that its receipt is missing. */ }
      progress(++done, rows.length);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return rows;
}
