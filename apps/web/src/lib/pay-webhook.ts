import { signPQ402Webhook, signSettlementWebhook, type CheckoutEvent, type CheckoutReceipt, type WebhookDelivery } from '@pq402xyz/sdk';
import { getFacilitator } from './facilitator';
import { parse, type CheckoutRecord, type PaymentRecord, type Stored, type StoredCustomer } from './pay-records';
import { orElse, PayRefusal, storeDown } from './pay-refusal';
import { commit, payKeys, read } from './pay-store';
import { postPublic } from './ssrf';

export const pendingWebhook = (eventId: string): WebhookDelivery => ({ eventId, status: 'pending', httpStatus: null, latencyMs: null, attempts: 0, lastAttemptAt: null, problem: null });

function sign(event: CheckoutEvent): { headers: Record<string, string>; body: string } {
  const body = JSON.stringify(event);
  const { secretKey } = getFacilitator().keys.mldsa65;
  // Two signatures over the same body. The first is what receivers from before the second one check.
  const { headers, timestamp } = signSettlementWebhook({ body, secretKey, eventId: event.id });
  return { headers: { 'content-type': 'application/json', 'user-agent': 'PQ402-Webhook/1', ...headers, ...signPQ402Webhook({ rawBody: body, secretKey, timestamp }).headers }, body };
}

const loadPayment = async (id: string) => parse<PaymentRecord>((await read([payKeys.payment(id)]))[0]);

/**
 * Sends the event of a settled payment and writes down how it went. The attempt is counted first. With `onlyIfAttempts`, nothing
 * is sent when someone else has begun in between. The URL is checked and resolved anew every time.
 */
export async function deliverWebhook(id: string, onlyIfAttempts?: number): Promise<WebhookDelivery | null> {
  let payment: Stored<PaymentRecord> | null = null;
  for (let i = 0; i < 5; i += 1) {
    payment = await loadPayment(id);
    const webhook = payment?.value.webhook;
    if (!payment || !webhook || (onlyIfAttempts !== undefined && webhook.attempts !== onlyIfAttempts)) return webhook ?? null;
    const next = { ...payment.value, webhook: { ...webhook, attempts: webhook.attempts + 1, lastAttemptAt: new Date().toISOString() } };
    if (await swap(payment, next)) { payment = { value: next, text: JSON.stringify(next) }; break; }
    payment = null;
  }
  if (!payment) throw new Error('The webhook is being sent by others');

  const { checkoutId, orderId, duplicate, settledAt, credit, webhook } = payment.value;
  const [receiptText, customerText, checkoutText] = await read([payKeys.receipt(id), payKeys.customer(id), payKeys.checkout(checkoutId)]);
  const { order, receipt } = parse<CheckoutReceipt>(receiptText)!.value;
  const customer = parse<StoredCustomer>(customerText)?.value;
  const url = parse<CheckoutRecord>(checkoutText)?.value.terms.webhookUrl;
  const { transaction, amount, asset, payer, payTo, qavviVerdict } = receipt.fields;
  const event: CheckoutEvent = {
    id: webhook!.eventId, type: 'payment.settled', createdAt: settledAt,
    eventId: webhook!.eventId, checkoutId, network: order.network, txId: transaction, amount, asset, payer, recipient: payTo, ...(order.splits && { splits: order.splits }),
    receipt, ...(qavviVerdict && { qavviVerdict }), timestamp: settledAt,
    data: { checkoutId, orderId, duplicate, customer: customer ? { ...customer.details, salt: customer.salt } : null, order, receipt, credit },
  };
  const { headers, body } = sign(event);
  const { status, latencyMs, problem } = await postPublic(url ?? '', headers, body);
  const delivery = { status: problem === null ? 'delivered' : 'failed', httpStatus: status, latencyMs, problem } as const;
  // Another attempt may have finished meanwhile. A delivery isn't undone by a later failure of the same event.
  for (let i = 0; i < 5; i += 1) {
    const now = await loadPayment(id);
    if (!now?.value.webhook) return null;
    if (now.value.webhook.status === 'delivered' && problem !== null && now.value.webhook.attempts > webhook!.attempts) return now.value.webhook;
    const result: WebhookDelivery = { ...now.value.webhook, ...delivery };
    if (await swap(now, { ...now.value, webhook: result })) return result;
  }
  return { ...webhook!, ...delivery };
}
const swap = (from: Stored<PaymentRecord>, to: PaymentRecord) => commit([{ key: payKeys.payment(to.id), from: from.text, to: JSON.stringify(to) }]);

/** Also after it was delivered, for a server that lost it. The event ID stays the same. */
export async function retryWebhook(account: string, paymentId: string): Promise<WebhookDelivery> {
  const payment = await orElse(loadPayment(paymentId), storeDown);
  if (!payment || payment.value.account !== account) throw new PayRefusal(404, 'payment_not_found', 'This account has no such payment.');
  const webhook = payment.value.webhook && (await orElse(deliverWebhook(paymentId), storeDown));
  if (!webhook) throw new PayRefusal(409, 'webhook_not_configured', 'This checkout has no webhook.');
  return webhook;
}

/** Sends a signed test event to the checkout's webhook, and says what was sent. What the server answered isn't passed on, apart from its status. */
export async function testWebhook({ id: checkoutId, terms }: CheckoutRecord) {
  if (!terms.webhookUrl) throw new PayRefusal(409, 'webhook_not_configured', 'This checkout has no webhook.');
  const id = `evt_test_${crypto.randomUUID()}`;
  const at = new Date().toISOString();
  const { headers, body } = sign({ id, type: 'webhook.test', createdAt: at, data: { checkoutId }, eventId: id, checkoutId, timestamp: at });
  const { status, latencyMs, problem } = await postPublic(terms.webhookUrl, headers, body);
  return { ok: true, eventId: id, httpStatus: status, latencyMs, problem, request: { url: terms.webhookUrl, headers, body } };
}
