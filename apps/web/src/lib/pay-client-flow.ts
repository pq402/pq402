import type { BridgeInstruction, BridgeReviewRequest, CheckoutNetwork, CheckoutOrder, CheckoutReceipt, CustomerDetails, EncryptedResponse, Fulfillment, PaymentRequired, PaymentRequirements, PreparedPayment, PublicFulfillment, QavviVerdict, SignedBridgeAuthorization, SignedSessionOpen, UnlockKey } from '@pq402xyz/sdk';
import { site } from '@/config/site';
import { ANSWER_MS, fetchInTime, inTime } from './in-time';
import { loadSdk, newAgent, requestFaucet } from './live-payment';
import { EDGENET, MAINNET, shareAmounts } from './pay-client';
import { keepUnlockKey, save, type CreditKey, type PrivateDetails, type SavedPayment, type SentPayment } from './pay-client-store';
import { WalletError, type ConnectedWallet } from './wallet-standard';

/** The buyer's side of a checkout. Keys are made in the page. The SDK is loaded when a payment starts, not before. */
type Sdk = Awaited<ReturnType<typeof loadSdk>>;
/** `charged` is false only when it is certain that no money moved. */
export class CheckoutError extends Error {
  constructor(readonly code: string, message: string, readonly charged: false | 'unknown' = false, readonly retryAfter = 0) { super(message); this.name = 'CheckoutError'; }
}
const MAYBE_PAID = 'The payment may have gone through, so check it before you pay again.';
const OFFLINE = 'Couldn’t reach PQ402. Check your connection and try again.';

/** An error in words. Once a payment was `sent`, an unexpected error says nothing about whether it went through. */
export function explain(error: unknown, sent = false): string {
  if (error instanceof CheckoutError || error instanceof WalletError) return error.message;
  if (sent) return `PQ402 couldn’t read the answer. ${MAYBE_PAID}`;
  return error instanceof Error && error.message ? `${error.message.replace(/\.$/, '')}. Nothing was sent.` : 'Something went wrong, and you haven’t paid. Try again.';
}

async function refusal(response: Response, sent = false): Promise<CheckoutError> {
  const body = (await response.json().catch(() => null)) as { error?: unknown; message?: unknown; charged?: unknown } | null;
  const code = typeof body?.error === 'string' ? body.error : `http_${response.status}`;
  const wait = Number(response.headers.get('retry-after')) || 0;
  // Once a payment was sent, only an explicit answer means that it wasn't taken.
  const charged = sent && body?.charged !== false ? 'unknown' : false;
  const said = typeof body?.message === 'string' ? body.message : '';
  // The server's words are about the request. The buyer has to know about the payment too.
  const message = charged ? (response.status === 429 ? `Too many requests, so PQ402 can’t check the payment right now. ${MAYBE_PAID}`
    : /may have gone through|before you pay again/.test(said) ? said : `${said || `PQ402 answered with an error (HTTP ${response.status}).`} ${MAYBE_PAID}`)
    : said ? said
      : response.status === 429 ? `Too many requests. Try again in ${wait || 60} seconds.` : `PQ402 couldn’t complete the request (HTTP ${response.status}). Try again.`;
  return new CheckoutError(code, message, charged, wait);
}

/** Calls PQ402's own API from its own page. The token goes in a header, never in the address. */
export async function api<T>(path: string, { body, token, ms }: { body?: unknown; token?: string; ms?: number } = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetchInTime(`/api/v1${path}`, {
      method: body === undefined ? 'GET' : 'POST', cache: 'no-store',
      headers: { ...(body !== undefined && { 'content-type': 'application/json' }), ...(token && { authorization: `Bearer ${token}` }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }, ms);
  } catch { throw new CheckoutError('offline', OFFLINE); }
  if (!response.ok) throw await refusal(response);
  return (await response.json()) as T;
}

/** The key that signs receipts and webhooks. On pq402.com it is the published one, which ships with this page. */
export async function receiptKey(sdk: Sdk): Promise<{ key: string; published: boolean }> {
  if (window.location.hostname === site.domain) return { key: (await import('./receipt-key')).PQ402_RECEIPT_KEY, published: true };
  // While the test network is down this answers 503, with the key all the same.
  const response = await fetchInTime('/api/v1/status', { cache: 'no-store' }).catch(() => { throw new CheckoutError('offline', OFFLINE); });
  const { receiptPublicKey } = ((await response.json().catch(() => null)) ?? {}) as { receiptPublicKey?: string };
  if (!sdk.decodeReceiptKey(receiptPublicKey)) throw new CheckoutError('no_receipt_key', 'PQ402 didn’t name its receipt key.');
  return { key: receiptPublicKey!, published: sdk.receiptKeyFingerprint(receiptPublicKey!) === sdk.HOSTED_RECEIPT_KEY };
}

/** `unlocks` says that the checkout has instant access. Then a key is made for every order, before it is paid. */
export interface OrderInput { promoCode?: string; customer?: CustomerDetails; credit?: SignedSessionOpen; unlocks?: boolean }
export interface Quote { required: PaymentRequired; terms: PaymentRequirements; order: CheckoutOrder; details: PrivateDetails | null; unlockKey?: UnlockKey }
interface Terms extends Omit<Quote, 'order'> { order: CheckoutOrder | null }

/** Leaves out what is empty, so that an empty field isn't sent as an email address. */
export function orderInput(promoCode: string, customer: CustomerDetails): OrderInput {
  const details = Object.fromEntries(Object.entries(customer).map(([name, value]) => [name, value?.trim()]).filter(([, value]) => value)) as CustomerDetails;
  return { ...(promoCode.trim() && { promoCode: promoCode.trim() }), ...(Object.keys(details).length && { customer: details }) };
}

async function getTerms(id: string, network: CheckoutNetwork, { unlocks, ...input }: OrderInput, made?: UnlockKey): Promise<Terms> {
  let unlockKey = made;
  let kemPublicKey: string | undefined;
  if (unlocks) {
    const sdk = await loadSdk();
    unlockKey ??= sdk.createUnlockKey(id);
    kemPublicKey = sdk.bytesToBase64(sdk.unlockKeyPair(unlockKey).publicKey);
  }
  let response: Response;
  try {
    response = await fetchInTime(`/api/v1/pay/${id}`, { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...input, kemPublicKey }) });
  } catch { throw new CheckoutError('offline', OFFLINE); }
  if (response.status !== 402) throw await refusal(response);
  const required = (await response.json().catch(() => null)) as PaymentRequired | null;
  const terms = required?.accepts?.find((item) => item.network === network);
  const order = (terms?.extra?.order as CheckoutOrder | undefined) ?? null;
  if (!required || !terms || (order && (order.checkoutId !== id || order.network !== network || order.total !== terms.amount))) throw invalidTerms();
  // The QR code's authorization is signed from the order alone, so the SDK wouldn't see these terms there.
  const { usableOffers } = await loadSdk();
  try { usableOffers([terms]); } catch { throw invalidTerms(); }
  // What is bought is released to the key in the order, so an order with any other key isn't this buyer's.
  if (order && order.fulfillmentKey !== unlockKey?.fulfillmentKey) throw invalidTerms();
  const salt = terms.extra?.customerSalt;
  return { required, terms, order, details: input.customer && typeof salt === 'string' ? { details: input.customer, salt } : null, ...(unlockKey && { unlockKey }) };
}
const invalidTerms = () => new CheckoutError('invalid_terms', 'PQ402’s answer doesn’t match this checkout, so nothing was signed. Reload the page and try again.');
/** Asks for the price of exactly this order. Nothing is signed or reserved. */
export async function getQuote(id: string, network: CheckoutNetwork, input: OrderInput): Promise<Quote> {
  const { order, ...rest } = await getTerms(id, network, input);
  if (!order) throw invalidTerms();
  return { ...rest, order };
}

/** What the page showed the buyer. A price that differs from it is never signed. */
export interface Shown { total: string; payTo: string; splits: { payTo: string; bps: number }[] | null; /** What the page says that the payment unlocks. */ unlocks?: PublicFulfillment | null }
export function matchesShown(order: CheckoutOrder, shown: Shown): boolean {
  if (order.total !== shown.total || order.payTo !== shown.payTo) return false;
  if (!shown.splits) return order.splits === null;
  const amounts = shareAmounts(shown.total, shown.splits);
  return amounts !== null && order.splits?.length === amounts.length && order.splits.every((share, i) => share.payTo === shown.splits![i]!.payTo && share.bps === shown.splits![i]!.bps && share.amount === amounts[i]);
}
function assertShown(order: CheckoutOrder, shown: Shown) {
  if (!matchesShown(order, shown)) throw new CheckoutError('price_changed', 'The price or the order has changed, so nothing was signed. Reload the page and review it.');
}
/** The order names what it unlocks only by a hash, so the kind and the name are compared with those in the terms. */
function assertUnlocks(terms: PaymentRequirements, { unlocks }: Shown) {
  const offered = terms.extra?.fulfillment as PublicFulfillment | undefined;
  if (offered?.kind !== unlocks?.kind || (offered?.label ?? null) !== (unlocks?.label ?? null)) throw new CheckoutError('price_changed', 'The seller changed what you get, so nothing was signed. Reload the page and review it.');
}

export type Step = 'wallet' | 'funds' | 'order' | 'review' | 'sign' | 'settle';
export type OnStep = (step: Step) => void;
type Sent = Extract<SavedPayment, { state: 'sent' }>;

const toSent = (sdk: Sdk, payment: PreparedPayment): SentPayment => ({
  url: payment.url, payload: payment.payload, terms: payment.terms, payer: payment.payer, transaction: payment.transaction, receiptKey: sdk.bytesToBase64(payment.receiptKey), ...(payment.fulfillmentClaim && { fulfillmentClaim: payment.fulfillmentClaim }),
});

/** A temporary ML-DSA-44 wallet, funded with test SOL. For credits, a key for the vouchers as well. Nothing is sent yet. */
export async function prepareEdgenet(id: string, input: OrderInput, shown: Shown, credit: { lifetimeSeconds: number } | null, onStep: OnStep): Promise<Sent> {
  onStep('wallet');
  const sdk = await loadSdk();
  const { agent, address } = newAgent(sdk);
  onStep('funds');
  // What is left over has to be enough to keep an account open, so 1 test SOL goes on top.
  const [key] = await Promise.all([receiptKey(sdk), requestFaucet(address, Number(BigInt(shown.total) + 1_000_000_000n)).catch((error: Error) => {
    // fetch answers a lost connection with a TypeError in the browser's own words. The payment isn't signed yet.
    throw error instanceof TypeError ? new CheckoutError('offline', OFFLINE) : new CheckoutError('faucet', error.message);
  })]);
  onStep('order');
  // An order for credits names the credit, which can only be signed once the payment exists. Until then there are only terms.
  const first = await getTerms(id, EDGENET, input);
  if (credit ? first.terms.amount !== shown.total || first.terms.payTo !== shown.payTo : !first.order) throw invalidTerms();
  if (first.order) assertShown(first.order, shown);
  assertUnlocks(first.terms, shown);
  onStep('sign');
  const payload = await sdk.createPaymentPayload({ required: first.required, requirements: first.terms, keys: { agent }, fulfillmentKey: first.unlockKey?.fulfillmentKey });
  const transaction = sdk.computeTransactionId(sdk.base64ToBytes((payload.payload as { transaction: string }).transaction));
  let quote = first;
  let creditKey: CreditKey | null = null;
  if (credit) {
    // The credit names this very payment, so it is signed after the transaction and priced into a second order.
    const seed = sdk.randomWalletSeed();
    const open = sdk.signSessionOpen({
      network: sdk.NETWORK_EDGENET_PQ, facilitator: shown.payTo, depositTransaction: transaction, cap: shown.total,
      expiresAt: new Date(Date.now() + credit.lifetimeSeconds * 1000).toISOString(),
    }, sdk.deriveMlDsa65Keypair(seed));
    quote = await getTerms(id, EDGENET, { ...input, credit: open }, first.unlockKey);
    if (!quote.order) throw invalidTerms();
    assertShown(quote.order, shown);
    assertUnlocks(quote.terms, shown);
    if (quote.order.creditSessionId !== sdk.sessionIdOf(open.fields)) throw new CheckoutError('invalid_terms', 'The order doesn’t name your credit, so nothing was sent.');
    creditKey = { seed: sdk.bytesToHex(seed), open };
  }
  const { order } = quote;
  if (!order) throw invalidTerms();
  // Throws unless the digest that gets paid is the digest of this order.
  const orderDigest = sdk.orderFromTerms(quote.terms)!;
  const payment = {
    url: quote.required.resource.url, payload: { ...payload, resource: quote.required.resource, accepted: quote.terms }, terms: quote.terms,
    payer: address, transaction, receiptKey: sdk.decodeReceiptKey(key.key)!,
    // The transaction doesn't name the order, so the wallet signs that apart.
    ...(quote.unlockKey && { fulfillmentClaim: sdk.signFulfillmentClaim({ orderDigest, transaction }, agent.secretKey!) }),
  };
  return { v: 1, state: 'sent', at: Date.now(), payment: toSent(sdk, payment), order, credit: creditKey, details: quote.details, ...(quote.unlockKey && { unlockKey: quote.unlockKey }) };
}

/** A review that passed, next to the transaction that the wallet is about to get. */
export interface ReviewShown {
  verdict: QavviVerdict;
  /** Every instruction, read from the exact bytes for the wallet. */
  instructions: BridgeInstruction[];
  /** Computed from those bytes again. */
  transactionDigest: string;
}
export interface ReviewOption { required: boolean; onReview: (review: ReviewShown) => void }

/** What a Mainnet payment goes through. The review is there only if the seller requires it or the buyer asked for it. */
export const mainnetSteps = (review: boolean): Step[] => (review ? ['order', 'review', 'sign', 'settle'] : ['order', 'sign', 'settle']);

/** In the address of the window that a frame opens, so that the buyer's choice isn't lost on the way. It can only turn the review on. */
export const REVIEW_HASH = '#qavvi-review';

/** The wallet signs an ordinary Mainnet transaction that names an ML-DSA-65 authorization by a one-time key. PQ402 sends it. */
export async function prepareMainnet(id: string, input: OrderInput, shown: Shown, wallet: ConnectedWallet, review: ReviewOption | null, onStep: OnStep): Promise<Sent> {
  onStep('order');
  const [sdk, quote] = await Promise.all([loadSdk(), getQuote(id, MAINNET, input)]);
  assertShown(quote.order, shown);
  assertUnlocks(quote.terms, shown);
  const reviewer = review ? await loadReview(review.required) : null;
  let passed: { evidence: unknown; verdict: QavviVerdict } | undefined;
  const limit = BigInt(shown.total);
  // Only the offer that was checked above, so the SDK can't pick another one.
  const payment = await sdk.prepareBridgePayment(quote.required.resource.url, new Response(JSON.stringify({ ...quote.required, accepts: [quote.terms] }), { status: 402 }), {
    wallet, authorizationKey: sdk.generateMlDsa65Keypair(), api: `${window.location.origin}/api/v1`,
    ...(quote.order.asset === 'USDC' ? { maxUsdc: limit } : { maxLamports: limit }),
    ...(reviewer && { review: async (request: BridgeReviewRequest) => { onStep('review'); return (passed = await reviewer(request)); } }),
    unlockKey: quote.unlockKey,
    beforeSign: ({ transaction, authorization }) => {
      if (review) {
        const { instructions, transactionDigest } = sdk.inspectBridgeTransaction(transaction);
        // The last look before the wallet opens: the reviewed transaction, the authorized one and these bytes are the same.
        if (!passed || passed.verdict.txDigest !== transactionDigest || authorization.fields.qavviVerdict?.verdictId !== passed.verdict.verdictId) throw reviewFailed(review.required);
        review.onReview({ verdict: passed.verdict, instructions, transactionDigest });
      }
      onStep('sign');
    },
  });
  return {
    v: 1, state: 'sent', at: Date.now(), payment: toSent(sdk, payment), order: quote.order, credit: null, details: quote.details, ...(quote.unlockKey && { unlockKey: quote.unlockKey }),
    ...(passed && { review: { evidence: passed.evidence, authorization: (payment.payload.payload as { authorization: SignedBridgeAuthorization }).authorization } }),
  };
}

const SKIP = 'Try again, or turn the review off to pay without it.';
const NEEDED = 'This seller requires it. Try again, or use the code under “Pay with an agent”.';
const reviewFailed = (required: boolean) => new CheckoutError('review_failed', `The review didn’t pass or didn’t answer. Nothing was signed. ${required ? NEEDED : SKIP}`);
/** Loaded only when a review is wanted. If it can't run here, the payment stops before anything is signed. */
async function loadReview(required: boolean) {
  let review: ReturnType<typeof import('@pq402xyz/sdk/qavvi').createQavviBridgeReview>;
  try { review = (await inTime(import('@pq402xyz/sdk/qavvi'))).createQavviBridgeReview(); } catch {
    throw new CheckoutError('review_unavailable', `The review can’t run in this browser. Nothing was signed. ${required ? 'This seller requires it, so use the code under “Pay with an agent”.' : 'Turn the review off to pay without it.'}`);
  }
  return async (request: BridgeReviewRequest) => { try { return await inTime(review(request)); } catch { throw reviewFailed(required); } };
}

const REST_MS = 10_000;
const PENDING_MS = 3_000;
const PENDING_FOR_MS = 120_000;
export interface Paid { receipt: CheckoutReceipt; redirectUrl: string | null; envelope?: EncryptedResponse }

/** Sends a signed payment, or sends the same one again. Saved first, so a reload finds it. */
export async function submit(id: string, sent: Sent): Promise<Paid> {
  save(id, sent);
  if (sent.unlockKey) keepUnlockKey(sent.unlockKey);
  const sdk = await loadSdk();
  const key = sdk.decodeReceiptKey(sent.payment.receiptKey);
  if (!key) throw new CheckoutError('invalid_saved_payment', 'The payment saved in this tab can’t be read. It may have gone through, so ask the seller before you pay again.', 'unknown');
  // One limit for the whole answer. The SDK's own ends with the headers.
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ANSWER_MS);
  try { return await read(id, sent, sdk, key, stop.signal); } finally { clearTimeout(timer); stop.abort(); }
}
async function read(id: string, sent: Sent, sdk: Sdk, receiptKey: Uint8Array, signal: AbortSignal): Promise<Paid> {
  let answer;
  try {
    // The payment names its public address. The request goes to the same path on this host.
    answer = await sdk.sendPayment({ ...sent.payment, receiptKey }, { fetch: (_, init) => fetch(`/api/v1/pay/${id}`, { ...init, signal, cache: 'no-store' }) });
  } catch { throw new CheckoutError('no_answer', `PQ402 didn’t answer. ${MAYBE_PAID}`, 'unknown'); }
  if (!answer.receipt) throw await refusal(answer.response, true);
  if (answer.receiptProblem) throw new CheckoutError('invalid_receipt', 'The receipt that came back doesn’t match this payment. Check the payment, or ask the seller before you pay again.', 'unknown');
  // The receipt has proved the payment, so the rest isn't waited for as long.
  const body = (await inTime(answer.response.json(), REST_MS).catch(() => null)) as { redirectUrl?: unknown; fulfillment?: EncryptedResponse } | null;
  return { receipt: { id: answer.receipt.hash, order: sent.order, receipt: answer.receipt }, redirectUrl: typeof body?.redirectUrl === 'string' ? body.redirectUrl : null, ...(body?.fulfillment && { envelope: body.fulfillment }) };
}
/** Whether to ask again without being told to. It is safe: the same payment can land only once, whatever the answer was. */
const isPending = (error: CheckoutError) => error.charged === 'unknown' && !error.code.startsWith('invalid_');
/** How long until the page asks again, or null once it has asked for so long that the buyer should know. `waited` is the time since the first request. */
export function askAgainIn(error: CheckoutError, waited: number): number | null {
  const wait = Math.max(PENDING_MS, error.retryAfter * 1_000);
  return isPending(error) && waited + wait < PENDING_FOR_MS ? wait : null;
}

/** A receipt that arrived without this tab's own payment, such as from a phone. Checked like any other. */
export async function getReceipt(receiptId: string, expected: { order: CheckoutOrder } | null): Promise<CheckoutReceipt> {
  const [sdk, found] = await Promise.all([loadSdk(), api<CheckoutReceipt>(`/pay/receipts/${receiptId}`)]);
  const { key } = await receiptKey(sdk);
  const checked = sdk.verifyCheckoutReceipt({ order: found.order, receipt: found.receipt }, sdk.decodeReceiptKey(key)!);
  const same = !expected || sdk.orderDigest(expected.order) === found.receipt.fields.order;
  if (!checked.valid || !same || found.receipt.hash !== receiptId) throw new CheckoutError('invalid_receipt', 'The receipt that came back doesn’t match this payment. Ask the seller before you pay again.', 'unknown');
  return { id: receiptId, order: found.order, receipt: found.receipt };
}

export interface QrAttempt { attemptId: string; url: string; expiresAt: string }
const AUTHORIZATION_MS = 600_000;

/** Signs the ML-DSA-65 authorization in this tab and asks for a Solana Pay address that a phone wallet can scan. No money moves. */
export async function requestQr(id: string, input: OrderInput, shown: Shown): Promise<{ saved: Extract<SavedPayment, { state: 'qr' }>; qr: QrAttempt }> {
  const [sdk, quote] = await Promise.all([loadSdk(), getQuote(id, MAINNET, input)]);
  assertShown(quote.order, shown);
  assertUnlocks(quote.terms, shown);
  const { order, required } = quote;
  const authorization = sdk.signBridgeAuthorization({
    payTo: order.payTo, amount: order.total, asset: order.asset, resource: required.resource.url, order: sdk.orderFromTerms(quote.terms),
    ...(order.splits && { splits: order.splits }),
    nonce: sdk.bytesToBase64(sdk.randomBytes(16)), expiresAt: new Date(Date.now() + AUTHORIZATION_MS).toISOString(),
  }, sdk.generateMlDsa65Keypair());
  const qr = await api<QrAttempt>(`/pay/${id}/qr`, { body: { orderDigest: sdk.orderDigest(order), authorization } });
  if (!/^qa_[1-9A-HJ-NP-Za-km-z]{16}$/.test(qr.attemptId) || !qr.url.startsWith(`solana:${encodeURIComponent(`${window.location.origin}/api/v1/pay/qr/`)}`)) throw new CheckoutError('invalid_answer', 'PQ402 didn’t return a QR code. Try again.');
  return { saved: { v: 1, state: 'qr', at: Date.now(), attemptId: qr.attemptId, order, details: quote.details, ...(quote.unlockKey && { unlockKey: quote.unlockKey }) }, qr };
}

const UNLOCK_PROBLEMS: Record<string, string> = {
  wrong_unlock_key: 'This access key belongs to another purchase. Choose the file for this one.',
  fulfillment_mismatch: 'What arrived doesn’t match your order, so it isn’t shown. Ask the seller, with your receipt.',
  no_fulfillment: 'This purchase doesn’t include instant access.',
};
/** Opens a purchase in this page. The key isn't sent: PQ402 answers with an envelope that only this key opens. */
export async function unlock({ id, order, receipt }: CheckoutReceipt, unlockKey: UnlockKey, given?: EncryptedResponse): Promise<Fulfillment> {
  const sdk = await loadSdk();
  try { sdk.unlockKeyPair(unlockKey); } catch { throw new CheckoutError('invalid_unlock_key', 'That file isn’t a PQ402 access key. Choose the pq402-unlock file you downloaded.'); }
  const [{ key }, envelope] = await Promise.all([receiptKey(sdk), given ?? api<{ envelope: EncryptedResponse }>(`/pay/receipts/${id}/fulfillment`).then((body) => body.envelope)]);
  const result = await sdk.unlockFulfillment({ order, receipt, envelope, unlockKey }, key);
  if (!result.unlocked) throw new CheckoutError(result.reason, UNLOCK_PROBLEMS[result.reason] ?? 'Your purchase couldn’t be opened. Try again, or ask the seller with your receipt.');
  return result.fulfillment;
}
