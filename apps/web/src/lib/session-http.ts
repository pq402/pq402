import type { SignedSessionVoucher } from '@pq402xyz/sdk';
import { json } from './cors';
import { clientIp, rateLimitExceeded, type SlidingWindowRateLimiter } from './rate-limit';
import { callSession, SessionRefusal } from './session';
import { isSessionEndpoint, SESSION_ENDPOINTS } from './session-rules';

export type Fields = Record<string, unknown>;
export const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * What the three session routes share: the rate limit, a body limit, one answer format and no leaks.
 * `serverMs` is measured from here to the answer, so it includes the signature checks, the store and the lookup.
 */
export async function sessionRoute(
  request: Request, limiter: SlidingWindowRateLimiter, fields: string[], maxBytes: number, handle: (body: Fields) => Promise<object | Response>,
): Promise<Response> {
  const started = performance.now();
  const serverMs = () => Math.round((performance.now() - started) * 10) / 10;
  const limited = limiter.check(clientIp(request));
  if (!limited.allowed) {
    const { body, headers } = rateLimitExceeded(limited.retryAfterSeconds);
    return json({ ...body, message: `Too many requests. Try again in ${limited.retryAfterSeconds} seconds.`, charged: false }, 429, { ...NO_STORE, ...headers }, request);
  }
  try {
    const body = await readJson(request, maxBytes);
    if (Object.keys(body).some((name) => !fields.includes(name))) throw new SessionRefusal(400, 'invalid_request', `The body takes only ${fields.join(', ')}.`);
    const answer = await handle(body);
    return answer instanceof Response ? answer : json({ ...answer, serverMs: serverMs() }, 200, NO_STORE, request);
  } catch (error) {
    if (error instanceof SessionRefusal) {
      const { status, code, message, charged, more } = error;
      return json({ ok: false, error: code, message, charged, ...more, serverMs: serverMs() }, status, { ...NO_STORE, ...(status === 503 && { 'Retry-After': '2' }) }, request);
    }
    // The cause may name an RPC server, so it stays here.
    console.error('[pq402] A session request failed unexpectedly.');
    return json({ ok: false, error: 'service_unavailable', message: 'PQ402 could not handle the request. Send the identical request again.', charged: 'unknown' }, 503, { ...NO_STORE, 'Retry-After': '5' }, request);
  }
}

/** Counts what arrives, because Content-Length can be missing or wrong. */
export async function readText(request: Request, maxBytes: number): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      void reader.cancel().catch(() => undefined);
      throw new SessionRefusal(413, 'body_too_large', `The body is limited to ${maxBytes} bytes.`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
async function readJson(request: Request, maxBytes: number): Promise<Fields> {
  const text = await readText(request, maxBytes);
  let body: unknown;
  try { body = text ? JSON.parse(text) : {}; } catch { throw new SessionRefusal(400, 'invalid_json', 'The body is not JSON.'); }
  if (!isObject(body)) throw new SessionRefusal(400, 'invalid_json', 'The body is not a JSON object.');
  return body;
}

/** A signed message has to have fields and a signature before anything looks inside. The rest is checked by the SDK. */
export function signedMessage<T>(value: unknown, code: string): T {
  if (!isObject(value) || !isObject(value.fields) || typeof value.signature !== 'string') throw new SessionRefusal(400, code, 'The signed message is missing or malformed.');
  return value as T;
}
/** Also a safe store key. */
export function sessionMessage<T>(value: unknown, code: string): T {
  const message = signedMessage<{ fields: Fields }>(value, code);
  if (typeof message.fields.sessionId !== 'string' || !/^[0-9a-f]{64}$/.test(message.fields.sessionId)) throw new SessionRefusal(400, code, 'sessionId must be 32 bytes in hex.');
  return message as T;
}

/** One paid call, from `/sessions/call` or from an MCP tool. Both go through this, so neither has rules of its own. */
export async function sessionCall({ endpoint, input = {}, voucher, kemPublicKey }: Fields) {
  if (!isSessionEndpoint(endpoint)) throw new SessionRefusal(400, 'unknown_endpoint', `endpoint must be one of ${Object.keys(SESSION_ENDPOINTS).join(', ')}.`);
  if (!isObject(input)) throw new SessionRefusal(400, 'invalid_input', 'input must be an object.');
  if (kemPublicKey !== undefined && typeof kemPublicKey !== 'string') throw new SessionRefusal(400, 'invalid_kem_public_key', 'kemPublicKey must be an ML-KEM-768 public key in base64.');
  return callSession(endpoint, input, sessionMessage<SignedSessionVoucher>(voucher, 'invalid_voucher'), kemPublicKey);
}
