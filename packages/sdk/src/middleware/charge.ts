// From the package's main entry, so that the framework subpaths don't each carry a copy of it.
import { createPaywall, HEADER_PAYMENT_SIGNATURE, type PaywallContext, type PaywallOptions, type SignedDeliveryReceipt } from "../index.js";

export type PaywallSteps = NonNullable<Parameters<typeof createPaywall>[1]>;

/** A settled payment, as the paid handler gets it. */
export interface Payment extends PaywallContext {
  /** The facilitator's ML-DSA-65 receipt. The buyer gets the same one in a header. */
  receipt: SignedDeliveryReceipt | null;
}

/** Either an answer that ends the request unpaid, or a payment and the headers its response has to carry. */
export type Charge = { answer: Response } | { payment: Payment; headers: Array<[string, string]> };

export function refusal(status: number, error: string, message: string): Response {
  return Response.json({ error, message }, { status, headers: { "cache-control": "no-store" } });
}

/** Doesn't say that nothing was charged: a Mainnet buyer has usually paid by now. */
export const unreadablePayment = () =>
  refusal(500, "payment_body_unreadable", "Something read the request body before the paywall could. No payment was read. If you already paid, contact the seller.");

/** Runs `createPaywall` with a handler that only takes note of the payment. The framework's own handler comes next. */
export function createCharge(options: PaywallOptions, steps?: PaywallSteps): (request: Request) => Promise<Charge> {
  const paywall = createPaywall(options, steps);
  return async (request) => {
    // Browsers ask with OPTIONS before they can pay. It must neither charge nor reach what is for sale.
    if (request.method === "OPTIONS") return { answer: new Response(null, { status: 204 }) };
    // HEAD has no body to deliver, so it gets the price and never settles.
    const asked = request.method === "HEAD" ? withoutPayment(request) : request;
    const paid: { payment?: Payment } = {};
    let answer: Response;
    try {
      answer = await paywall(asked, (_request, context) => {
        paid.payment = { ...context, receipt: context.settle.receipt ?? null };
        return new Response(null);
      });
    } catch {
      // Not passed on: the error may name an internal address.
      const message = "The facilitator gave no clear answer. If you sent a payment it may have gone through, so look it up before you pay again.";
      return { answer: refusal(502, "facilitator_unreachable", message) };
    }
    if (paid.payment) return { payment: paid.payment, headers: [...answer.headers] };
    answer.headers.set("cache-control", "no-store");
    return { answer };
  };
}

function withoutPayment({ url, headers: given }: Request): Request {
  const headers = new Headers(given);
  headers.delete(HEADER_PAYMENT_SIGNATURE);
  headers.delete("x-payment");
  headers.delete("content-type");
  return new Request(url, { method: "HEAD", headers });
}

/** What was paid for shouldn't be served to others from a cache, unless the handler says so. */
export const PAID_CACHE_CONTROL = "private, no-store";
