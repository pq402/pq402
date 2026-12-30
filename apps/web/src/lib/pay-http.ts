import {
  decodeHeaderJson, encodeHeaderJson, HEADER_PAYMENT_REQUIRED, HEADER_PAYMENT_RESPONSE, HEADER_PAYMENT_SIGNATURE, HEADER_PQ402_RECEIPT, HEADER_PQ402_TRANSACTION, X402_VERSION,
  type PaymentRequired, type SignedDeliveryReceipt,
} from '@pq402xyz/sdk';
import { corsHeaders, json, withCors } from './cors';
import { UNREADABLE } from './pay-charged';
import { isObject, type Fields } from './pay-input';
import { later } from './pay-later';
import { invalid, outcomeUnknown, PayRefusal } from './pay-refusal';
import { PAY_LIMITS } from './pay-rules';
import { sweep } from './pay-settle';
import { publicOrigin, publicUrl } from './public-origin';
import { clientIp, networkOf, payMainnetTotalLimiter, rateLimitExceeded, type SlidingWindowRateLimiter } from './rate-limit';

const NO_STORE = { 'Cache-Control': 'no-store' };
/** Clients read the terms from the body when this header is missing. Many of them refuse headers over 16 KB. */
const MAX_TERMS_HEADER = 12_000;
const PRODUCTION = 'https://pq402.com';

/**
 * The origin in links, terms and receipts: `PQ402_PUBLIC_URL` if it is set. Otherwise the request's own. A visitor writes the Host
 * header, so then only this site's own names and local addresses count, and anything else becomes the production address.
 */
export function payOrigin(request: Request): string {
  const set = publicOrigin();
  if (set !== null) return set;
  const { origin, hostname } = new URL(request.url);
  const own = ['pq402.com', 'www.pq402.com', process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL];
  return own.includes(hostname) || (!process.env.VERCEL && ['localhost', '127.0.0.1'].includes(hostname)) ? origin : PRODUCTION;
}
export const checkoutUrl = (request: Request, id: string) => `${payOrigin(request)}/api/v1/pay/${id}`;

/** What every route of PQ402 Pay shares: the rate limit, one format of refusals, no caching and no leaks. */
export async function payRoute(request: Request, limiter: SlidingWindowRateLimiter, handle: () => Promise<object | Response>, { status = 200, paid = false }: { status?: number; paid?: boolean } = {}): Promise<Response> {
  const limited = limiter.check(networkOf(clientIp(request)));
  if (!limited.allowed) return tooMany(request, limited.retryAfterSeconds, paid);
  try {
    const answer = await handle();
    if (!(answer instanceof Response)) return json(answer, status, NO_STORE, request);
    const response = withCors(answer, request);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch (error) {
    // An earlier identical request may have settled the payment, and only the store knows.
    if (error instanceof PayRefusal) return refusal(request, paid && error.code === 'pay_store_unavailable' ? outcomeUnknown() : error);
    // The cause may name an RPC server, so it stays here.
    console.error('[pq402] A PQ402 Pay request failed unexpectedly.');
    return refusal(request, new PayRefusal(503, 'service_unavailable', 'PQ402 could not handle the request. Send the identical request again.', paid ? 'unknown' : false));
  }
}
function tooMany(request: Request, retryAfterSeconds: number, paid: boolean): Response {
  const { body, headers } = rateLimitExceeded(retryAfterSeconds);
  // The request wasn't looked at. If it has a payment, an earlier identical request may have settled it.
  return json({ ...body, message: `Too many requests. Try again in ${retryAfterSeconds} seconds.`, charged: paid ? 'unknown' : false }, 429, { ...NO_STORE, ...headers }, request);
}
/** Mainnet is asked through one allowance that all visitors share. */
export function shareMainnet(): void {
  const { allowed, retryAfterSeconds } = payMainnetTotalLimiter.check('all');
  if (!allowed) throw new PayRefusal(429, 'rate_limited', `Too many Mainnet requests. Try again in ${retryAfterSeconds} seconds.`, 'unknown', { retryAfterSeconds });
}

function refusal(request: Request, { status, code, message, charged, more }: PayRefusal): Response {
  const seconds = (more as { retryAfterSeconds?: number }).retryAfterSeconds;
  const { transaction } = more as { transaction?: string };
  return json({ ok: false, error: code, message, charged, ...more }, status, {
    ...NO_STORE,
    ...(seconds !== undefined ? { 'Retry-After': String(seconds) } : status === 503 && { 'Retry-After': '2' }),
    // Where x402 clients look for the reason.
    ...(status === 402 && { [HEADER_PAYMENT_REQUIRED]: encodeHeaderJson({ x402Version: X402_VERSION, error: code, resource: { url: publicUrl(request) }, accepts: [] } satisfies PaymentRequired) }),
    ...(transaction && { [HEADER_PQ402_TRANSACTION]: transaction }),
  }, request);
}

export function termsResponse(request: Request, terms: PaymentRequired): Response {
  const header = encodeHeaderJson(terms);
  return new Response(JSON.stringify(terms), { status: 402, headers: { ...corsHeaders(request), ...NO_STORE, 'content-type': 'application/json', ...(header.length <= MAX_TERMS_HEADER && { [HEADER_PAYMENT_REQUIRED]: header }) } });
}

export function paidResponse(request: Request, answer: { receipt: SignedDeliveryReceipt }): Response {
  const { fields, hash } = answer.receipt;
  return json(answer, 200, {
    ...NO_STORE,
    [HEADER_PAYMENT_RESPONSE]: encodeHeaderJson({ success: true, payer: fields.payer, transaction: fields.transaction, network: fields.network, amount: fields.amount, receiptHash: hash }),
    [HEADER_PQ402_RECEIPT]: encodeHeaderJson(answer.receipt),
    [HEADER_PQ402_TRANSACTION]: fields.transaction,
  }, request);
}

/** Null without a body. Counts what arrives, because Content-Length can be missing or wrong. */
export async function readBody(request: Request, maxBytes: number): Promise<Fields | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      void reader.cancel().catch(() => undefined);
      throw new PayRefusal(413, 'body_too_large', `The body is limited to ${maxBytes} bytes.`);
    }
    chunks.push(value);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return null;
  let body: unknown;
  try { body = JSON.parse(text); } catch { throw invalid('invalid_json', 'The body is not JSON.'); }
  if (!isObject(body)) throw invalid('invalid_json', 'The body is not a JSON object.');
  return body;
}
export async function mustReadBody(request: Request, maxBytes: number): Promise<Fields> {
  const body = await readBody(request, maxBytes);
  if (!body) throw invalid('invalid_json', 'The body is empty.');
  return body;
}
type ReadRequest = { offered: unknown } & ({ body: Fields | null; fields: Fields } | { problem: unknown });
/** `offered` is the payment. A problem is thrown later, once the checkout says whether real money can be in question. */
export async function readPaidRequest(request: Request): Promise<ReadRequest> {
  try {
    const body = await readBody(request, PAY_LIMITS.payBody);
    const { paymentPayload: offered, ...fields } = withHeader(request, body);
    return { offered, body, fields };
  } catch (problem) { return { offered: UNREADABLE, problem }; }
}

/** A payment arrives in the header, as `paymentPayload` in the body, or as the whole body, as it can at any PQ402 paywall. */
function withHeader(request: Request, body: Fields | null): Fields {
  const header = request.headers.get(HEADER_PAYMENT_SIGNATURE) ?? request.headers.get('X-PAYMENT');
  if (header && header !== 'body') {
    let payment: unknown;
    try { payment = decodeHeaderJson<unknown>(header); } catch { payment = null; }
    if (!isObject(payment)) throw invalid('invalid_payment', 'The payment in the header can’t be read.');
    return { ...body, paymentPayload: payment };
  }
  if (body && 'payload' in body && 'accepted' in body) return { paymentPayload: body };
  return body ?? {};
}
/** An ID from the address, before it becomes a part of a store key. */
export function pathId(value: string, pattern: RegExp, code = 'checkout_not_found'): string {
  if (!pattern.test(value)) throw new PayRefusal(404, code, 'There is nothing with this ID.');
  return value;
}

/** Once the answer is sent, a few payments that nobody came back for are finished. At most once in five seconds for each server. */
let lastSweep = 0;
export async function sweepLater(): Promise<void> {
  if (Date.now() - lastSweep < 5_000) return;
  lastSweep = Date.now();
  await later(() => sweep(), 'Looking after unfinished payments');
}
