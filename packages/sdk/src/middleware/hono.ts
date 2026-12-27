import { HEADER_PAYMENT_SIGNATURE, type PaywallOptions } from "../index.js";
import { createReceiptGate, targetOf, type ReceiptAccess, type RequireReceiptOptions } from "../receipts/gate.js";
import { createCharge, PAID_CACHE_CONTROL, unreadablePayment, type Payment } from "./charge.js";
import { dropInCharge, PQ402OptionsError, type PQ402ErrorCode, type PQ402Options, type VerifiedPayment } from "./drop-in.js";

export { PQ402OptionsError };
export type { PQ402ErrorCode, PQ402Options, VerifiedPayment };
export type { Payment, PaywallOptions, ReceiptAccess, RequireReceiptOptions };

/** For `new Hono<{ Variables: PaywallVariables }>()`, which gives `c.get("payment")` its type. */
export interface PaywallVariables {
  payment: Payment;
}

/** The same for `pq402Middleware`, whose payment always has a receipt. */
export interface PQ402Variables {
  payment: VerifiedPayment;
}

/** For `new Hono<{ Variables: ReceiptVariables }>()`, which gives `c.get("receiptAccess")` its type. */
export interface ReceiptVariables {
  receiptAccess: ReceiptAccess;
}

/** The parts of Hono's context that are used here. */
export interface HonoLikeContext {
  req: { raw: Request; text(): Promise<string> };
  res: Response;
  set(key: "payment", value: Payment): void;
  header(name: string, value: string): void;
}

export interface HonoReceiptContext {
  req: { raw: Request };
  res: Response;
  set(key: "receiptAccess", value: ReceiptAccess): void;
  header(name: string, value: string): void;
}

/**
 * Hono middleware that charges for the routes after it. Use it for `GET`, which returns the price, and for `POST`,
 * which carries the payment. Handlers find the payment in `c.get("payment")`. If one throws, Hono's error response
 * still has the receipt. Put CORS middleware before this one.
 */
export function paywall(options: PaywallOptions) {
  return chargeFirst(createCharge(options));
}

/**
 * Hono middleware that charges for the routes after it, in one call. Use it for `GET`, which returns the price, and for
 * `POST`, which carries the payment. Handlers run once the payment has settled and its receipt has been verified, and find
 * both in `c.get("payment")`. Runs on Edgenet, with test SOL, unless `network` says otherwise. Put CORS middleware before
 * this one. Comes after SDK 0.8.0. A wrong option throws a `PQ402OptionsError` when the server starts.
 */
export function pq402Middleware(options: PQ402Options) {
  return chargeFirst(dropInCharge(options));
}

function chargeFirst(charge: ReturnType<typeof createCharge>) {
  return async (c: HonoLikeContext, next: () => Promise<void>): Promise<Response | void> => {
    const request = await unreadRequest(c);
    if (!request) return unreadablePayment();
    const result = await charge(request);
    if ("answer" in result) return result.answer;
    c.set("payment", result.payment);
    await next();
    // Hono has turned errors into responses by now. These headers go on whatever the answer is.
    for (const [name, value] of result.headers) c.header(name, value);
    if (!c.res.headers.has("cache-control")) c.header("cache-control", PAID_CACHE_CONTROL);
  };
}

/**
 * Hono middleware that lets only the payer of a receipt through, and charges nothing. The caller sends the headers from
 * `createReceiptProof`. Checked offline. Handlers find the receipt in `c.get("receiptAccess")`. It never reads the body,
 * and the proof doesn't cover it. Put CORS middleware before this one.
 */
export function requireReceipt(options: RequireReceiptOptions) {
  const gate = createReceiptGate(options);
  return async (c: HonoReceiptContext, next: () => Promise<void>): Promise<Response | void> => {
    const { raw } = c.req;
    const result = await gate({ method: raw.method, target: targetOf(raw), header: (name) => raw.headers.get(name) });
    if ("answer" in result) return result.answer;
    c.set("receiptAccess", result.access);
    await next();
    if (!c.res.headers.has("cache-control")) c.header("cache-control", PAID_CACHE_CONTROL);
  };
}

/** Middleware such as a validator may have read the body already. Hono keeps a copy, unless it was read behind its back. */
async function unreadRequest({ req }: HonoLikeContext): Promise<Request | null> {
  const { raw } = req;
  if (!raw.bodyUsed) return raw;
  try {
    return new Request(raw.url, { method: raw.method, headers: raw.headers, body: await req.text() });
  } catch {
    return raw.headers.has(HEADER_PAYMENT_SIGNATURE) ? null : new Request(raw.url, { method: raw.method });
  }
}
