import {
  ASSET_SOL, createPaywall, decodeHeaderJson, encodeHeaderJson, HEADER_PAYMENT_REQUIRED, HEADER_PAYMENT_SIGNATURE, SCHEME_EXACT, X402_VERSION,
  type PaymentPayload, type PaymentRequired,
} from '@pq402xyz/sdk';
import { json, withCors } from './cors';
import { getFacilitator } from './facilitator';
import type { PaidEndpoint } from './paid-endpoints';
import { clientIp, paidRateLimiter, rateLimitExceeded } from './rate-limit';

export const MAX_BODY_BYTES = 65_536;

/** The input is wrong: 400. */
export class BadInput extends Error {
  constructor(readonly code: string) { super(code); }
}
/** The work can't be done now: 503. */
export class Unavailable extends Error {
  constructor(readonly code: string, readonly retryAfterSeconds = 15) { super(code); }
}

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * One paid API. `parse` checks the input and `work` makes the result.
 *
 * The order protects the payer: the input is checked, then the payment, then the work is done, and only then
 * is the payment settled. Whatever goes wrong before that costs nothing. The SDK's paywall settles before it
 * calls its handler, so the handler here only hands over a result that already exists.
 */
export function paidRoute<Input>(endpoint: PaidEndpoint, parse: (value: unknown) => Input, work: (input: Input) => Promise<object>) {
  return async (request: Request): Promise<Response> => {
    const limited = paidRateLimiter.check(clientIp(request));
    if (!limited.allowed) {
      const { body, headers } = rateLimitExceeded(limited.retryAfterSeconds);
      return json({ ...body, charged: false }, 429, headers, request);
    }
    const refuse = (error: string, status: number, headers?: HeadersInit) => json({ ok: false, error, charged: false }, status, headers, request);

    const text = await readBody(request);
    if (text === null) return refuse('body_too_large', 413);
    let body: unknown = {};
    if (text.trim()) {
      try { body = JSON.parse(text); } catch { return refuse('invalid_json', 400); }
      if (!isObject(body)) return refuse('invalid_json', 400);
    }

    const facilitator = getFacilitator();
    const paywall = createPaywall({ priceLamports: endpoint.lamports, description: endpoint.name, facilitator });
    const { payment, fields } = readPayment(request, body as Fields);
    if (!payment) return withCors(await paywall(bare(request), nothing), request);

    let input: Input;
    try { input = readInput(endpoint, fields, parse); } catch (error) {
      if (error instanceof BadInput) return refuse(error.code, 400);
      throw error;
    }

    const denied = async (reason: string) => {
      const terms = (await (await paywall(bare(request), nothing)).json()) as PaymentRequired;
      const required = { ...terms, error: reason };
      return json(required, 402, { [HEADER_PAYMENT_REQUIRED]: encodeHeaderJson(required) }, request);
    };
    // The payer writes this field and doesn't sign it, so it catches mistakes and not much else.
    if (!isForThis(payment, endpoint)) return denied('resource_mismatch');
    const verified = await facilitator.verify({
      x402Version: X402_VERSION,
      paymentPayload: payment,
      paymentRequirements: { scheme: SCHEME_EXACT, network: facilitator.network, amount: endpoint.lamports, asset: ASSET_SOL, payTo: facilitator.payTo, maxTimeoutSeconds: 60 },
    });
    if (!verified.isValid) return denied(verified.invalidReason ?? 'invalid_payload');

    let result: object;
    try { result = await work(input); } catch (error) {
      if (error instanceof Unavailable) return refuse(error.code, 503, { 'Retry-After': String(error.retryAfterSeconds) });
      // The error itself could name an RPC server.
      console.error(`[pq402] ${endpoint.id} failed before settling.`);
      return refuse('service_unavailable', 503, { 'Retry-After': '15' });
    }

    const response = await paywall(bare(request, payment), (_, { settle }) =>
      Response.json(
        { ok: true, endpoint: endpoint.id, result, transaction: settle.transaction, network: settle.network, receipt: settle.receipt },
        { headers: { 'Cache-Control': 'no-store' } },
      ));
    return withCors(response, request);
  };
}

/** Never reached: without a payment, the paywall answers 402 by itself. */
const nothing = () => new Response(null, { status: 500 });

/** The same URL, which the terms and the receipt name, with only the payment inside. */
const bare = (request: Request, payment?: PaymentPayload) =>
  new Request(request.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payment ? { paymentPayload: payment } : {}) });

/** A payment arrives in the header, as `paymentPayload` in the body, or as the whole body, as it can at any PQ402 paywall. */
function readPayment(request: Request, body: Fields): { payment: PaymentPayload | null; fields: Fields } {
  const { paymentPayload, ...fields } = body;
  const header = request.headers.get(HEADER_PAYMENT_SIGNATURE) ?? request.headers.get('X-PAYMENT');
  if (header && header !== 'body') {
    try {
      const payment = decodeHeaderJson<unknown>(header);
      return { payment: isObject(payment) ? (payment as unknown as PaymentPayload) : null, fields };
    } catch { return { payment: null, fields }; }
  }
  if (isObject(paymentPayload)) return { payment: paymentPayload as unknown as PaymentPayload, fields };
  if ('payload' in body && 'accepted' in body) return { payment: body as unknown as PaymentPayload, fields: {} };
  return { payment: null, fields };
}

/** An unknown field is refused, so a misspelled one is never paid for and ignored. */
function readInput<Input>({ input }: PaidEndpoint, fields: Fields, parse: (value: unknown) => Input): Input {
  if (Object.keys(fields).some((name) => name !== input?.field)) throw new BadInput('unknown_field');
  const value = input ? fields[input.field] : undefined;
  if (input?.required && value === undefined) throw new BadInput(`${input.field}_required`);
  if (value !== undefined && (typeof value !== 'string' || !value.trim() || value.length > input!.maxChars)) throw new BadInput(`invalid_${input!.field}`);
  return parse(value);
}

function isForThis(payment: PaymentPayload, { path }: PaidEndpoint): boolean {
  const url: unknown = (payment.resource as { url?: unknown } | null | undefined)?.url;
  if (url === undefined) return true;
  try { return new URL(String(url)).pathname === path; } catch { return false; }
}

/** Null when it is too long. Stops reading there, whatever Content-Length says. */
async function readBody(request: Request): Promise<string | null> {
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = '', size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.length;
    if (size > MAX_BODY_BYTES) {
      void reader.cancel().catch(() => undefined);
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}
