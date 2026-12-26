import { HEADER_PAYMENT_SIGNATURE, type PaywallOptions } from "../index.js";
import { createCharge, PAID_CACHE_CONTROL, unreadablePayment, type Payment } from "./charge.js";

export type { Payment, PaywallOptions };

/** For `new Hono<{ Variables: PaywallVariables }>()`, which gives `c.get("payment")` its type. */
export interface PaywallVariables {
  payment: Payment;
}

/** The parts of Hono's context that are used here. */
export interface HonoLikeContext {
  req: { raw: Request; text(): Promise<string> };
  res: Response;
  set(key: "payment", value: Payment): void;
  header(name: string, value: string): void;
}

/**
 * Hono middleware that charges for the routes after it. Use it for `GET`, which returns the price, and for `POST`,
 * which carries the payment. Handlers find the payment in `c.get("payment")`. If one throws, Hono's error response
 * still has the receipt. Put CORS middleware before this one.
 */
export function paywall(options: PaywallOptions) {
  const charge = createCharge(options);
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
