import {
  ASSET_SOL, createPaywall, decodeHeaderJson, decodeKemPublicKey, encodeHeaderJson, encryptPaidResponse, HEADER_PAYMENT_REQUIRED, HEADER_PAYMENT_SIGNATURE,
  HEADER_PQ402_KEM_PUBLIC_KEY, SCHEME_EXACT, X402_VERSION,
  type PaymentPayload, type PaymentRequired,
} from '@pq402xyz/sdk';
import { json, withCors } from './cors';
import { getFacilitator } from './facilitator';
import type { PaidEndpoint } from './paid-endpoints';
import { publicUrl } from './public-origin';
import { clientIp, paidRateLimiter, rateLimitExceeded } from './rate-limit';

export const MAX_BODY_BYTES = 65_536;
/** Checked before the URL in a payment is parsed, because parsing a very long host name is slow. */
export const MAX_RESOURCE_URL = 2_048;
/** Solana's native mint: the address that stands for SOL where a directory or client expects an address. */
export const NATIVE_MINT = 'So11111111111111111111111111111111111111112';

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
 *
 * With an ML-KEM-768 public key in `X-PQ402-KEM-Public-Key`, the answer has `encrypted` in place of `result`.
 */
export function paidRoute<Input>(endpoint: PaidEndpoint, parse: (value: unknown) => Input, work: (input: Input) => Promise<object>) {
  return async (request: Request): Promise<Response> => {
    const limited = paidRateLimiter.check(clientIp(request));
    if (!limited.allowed) {
      const { body, headers } = rateLimitExceeded(limited.retryAfterSeconds);
      return json({ ...body, charged: false }, 429, headers, request);
    }
    const refuse = (error: string, status: number, headers?: HeadersInit) => json({ ok: false, error, charged: false }, status, headers, request);

    let kemKey: Uint8Array | null = null;
    const kemHeader = request.headers.get(HEADER_PQ402_KEM_PUBLIC_KEY);
    if (kemHeader !== null) {
      try { kemKey = decodeKemPublicKey(kemHeader); } catch { return refuse('invalid_kem_public_key', 400); }
    }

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
    const unpaid = async (reason?: string) => {
      const response = await paywall(bare(request), nothing);
      // Anything else, such as a 414 for a long URL, has no terms.
      return withCors(response.status === 402 ? await nameByAddress(response, reason) : response, request);
    };
    if (!payment) return unpaid();

    let input: Input;
    try { input = readInput(endpoint, fields, parse); } catch (error) {
      if (error instanceof BadInput) return refuse(error.code, 400);
      throw error;
    }

    // The payer writes this field and doesn't sign it, so it catches mistakes and not much else.
    if (!isForThis(payment, endpoint)) return unpaid('resource_mismatch');
    const verified = await facilitator.verify({
      x402Version: X402_VERSION,
      paymentPayload: payment,
      paymentRequirements: { scheme: SCHEME_EXACT, network: facilitator.network, amount: endpoint.lamports, asset: ASSET_SOL, payTo: facilitator.payTo, maxTimeoutSeconds: 60 },
    });
    if (!verified.isValid) return unpaid(verified.invalidReason ?? 'invalid_payload');

    let result: object;
    const encrypt = (publicKey: Uint8Array, receiptId: string) => encryptPaidResponse({ publicKey, receiptId, body: JSON.stringify(result) });
    try {
      result = await work(input);
      // The receipt that the envelope is bound to exists only after settling. This rehearsal finds anything that could go wrong while it still costs nothing.
      if (kemKey) await encrypt(kemKey, '0'.repeat(64));
    } catch (error) {
      if (error instanceof Unavailable) return refuse(error.code, 503, { 'Retry-After': String(error.retryAfterSeconds) });
      // The error itself could name an RPC server.
      console.error(`[pq402] ${endpoint.id} failed before settling.`);
      return refuse('service_unavailable', 503, { 'Retry-After': '15' });
    }

    const response = await paywall(bare(request, payment), async (_, { settle }) =>
      Response.json(
        { ok: true, endpoint: endpoint.id, ...(kemKey ? { encrypted: await encrypt(kemKey, settle.receipt!.hash) } : { result }), transaction: settle.transaction, network: settle.network, receipt: settle.receipt },
        { headers: { 'Cache-Control': 'no-store' } },
      ));
    return withCors(response.status === 402 ? await nameByAddress(response) : response, request);
  };
}

/**
 * Offers the same terms twice in a 402: first with the asset as `SOL`, which PQ402 clients read, then with its mint address,
 * which directories such as 402 Index require. Either way the payment is one native SOL transfer, and that is what gets checked.
 * The second offer leaves out the public keys, because the header has to stay under the 16 KB that many clients accept.
 */
async function nameByAddress(response: Response, reason?: string): Promise<Response> {
  const terms = (await response.json()) as PaymentRequired;
  const first = terms.accepts[0]!;
  const { feePayer, feePayerBump, recentBlockhash, transactionVersion, signatureScheme } = first.extra as Record<string, unknown>;
  const extra = { asset: ASSET_SOL, sameAs: 0, feePayer, feePayerBump, recentBlockhash, transactionVersion, signatureScheme };
  const required = { ...terms, ...(reason && { error: reason }), accepts: [first, { ...first, asset: NATIVE_MINT, extra }] };
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  headers.set(HEADER_PAYMENT_REQUIRED, encodeHeaderJson(required));
  return Response.json(required, { status: 402, headers });
}

/** Never reached: without a payment, the paywall answers 402 by itself. */
const nothing = () => new Response(null, { status: 500 });

/** The same URL, which the terms and the receipt name, with only the payment inside. */
const bare = (request: Request, payment?: PaymentPayload) =>
  new Request(publicUrl(request), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payment ? { paymentPayload: payment } : {}) });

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
  if (typeof url !== 'string' || url.length > MAX_RESOURCE_URL) return false;
  try { return new URL(url).pathname === path; } catch { return false; }
}

/** Null when it is too long. Stops reading there, whatever Content-Length says. */
export async function readBody(request: Request, maxBytes = MAX_BODY_BYTES): Promise<string | null> {
  if (Number(request.headers.get('content-length')) > maxBytes) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = '', size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.length;
    if (size > maxBytes) {
      void reader.cancel().catch(() => undefined);
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}
