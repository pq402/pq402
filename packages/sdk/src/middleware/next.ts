import type { PaywallOptions } from "../index.js";
import { createReceiptGate, targetOf, type ReceiptAccess, type RequireReceiptOptions } from "../receipts/gate.js";
import { createCharge, PAID_CACHE_CONTROL, refusal, type Payment } from "./charge.js";

export type { Payment, PaywallOptions, ReceiptAccess, RequireReceiptOptions };

/** What Next.js passes to a route handler. */
export interface RouteContext {
  params: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Charges for a Next.js App Router route. Export the result as both `GET`, which returns the price, and `POST`,
 * which carries the payment. The handler runs after the payment has settled, and finds it in `context.payment`.
 * If it throws, the answer is a 500 that still has the receipt.
 *
 * Options are checked on the first request, so `next build` works without the server's settings.
 */
export function withPaywall<Context = RouteContext, Req extends Request = Request>(
  options: PaywallOptions,
  handler: (request: Req, context: Context & { payment: Payment }) => Promise<Response> | Response,
): (request: Req, context: Context) => Promise<Response> {
  let charge: ReturnType<typeof createCharge> | undefined;
  return async (request, context) => {
    charge ??= createCharge(options);
    const result = await charge(request);
    if ("answer" in result) return result.answer;
    const { payment, headers } = result;
    try {
      return withHeaders(await handler(request, { ...context, payment }), headers);
    } catch (error) {
      return withHeaders(thrownResponse(error), headers);
    }
  };
}

/**
 * Opens a Next.js App Router route only to the payer of a receipt, and charges nothing. The caller sends the headers from
 * `createReceiptProof`. Checked offline. The handler finds the receipt in `context.receiptAccess`. The proof doesn't cover
 * the body. Export the result as each method that the route has.
 *
 * Options are checked on the first request, so `next build` works without the server's settings.
 */
export function requireReceipt<Context = RouteContext, Req extends Request = Request>(
  options: RequireReceiptOptions,
  handler: (request: Req, context: Context & { receiptAccess: ReceiptAccess }) => Promise<Response> | Response,
): (request: Req, context: Context) => Promise<Response> {
  let gate: ReturnType<typeof createReceiptGate> | undefined;
  return async (request, context) => {
    gate ??= createReceiptGate(options);
    const result = await gate({ method: request.method, target: targetOf(request), header: (name) => request.headers.get(name) });
    if ("answer" in result) return result.answer;
    return withHeaders(await handler(request, { ...context, receiptAccess: result.access }), []);
  };
}

function withHeaders(response: Response, added: Array<[string, string]>): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of added) headers.set(name, value);
  if (!headers.has("cache-control")) headers.set("cache-control", PAID_CACHE_CONTROL);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** Next.js's `redirect()` and `notFound()` work by throwing. Left alone, their responses would lose the receipt. */
function thrownResponse(error: unknown): Response {
  const digest = (error as { digest?: unknown } | null)?.digest;
  const parts = typeof digest === "string" ? digest.split(";") : [];
  const redirect = parts[0] === "NEXT_REDIRECT" ? Number(parts.at(-2)) : 0;
  if ([303, 307, 308].includes(redirect)) return new Response(null, { status: redirect, headers: { location: parts.slice(2, -2).join(";") } });
  const status = parts[0] === "NEXT_HTTP_ERROR_FALLBACK" ? Number(parts[1]) : 0;
  if ([401, 403, 404].includes(status)) return new Response(null, { status });
  // Next.js logs what a route throws, but this error doesn't reach it.
  console.error(error);
  return refusal(500, "handler_failed", "The payment settled, but the server failed to answer. Keep the receipt, and don't pay again.");
}
