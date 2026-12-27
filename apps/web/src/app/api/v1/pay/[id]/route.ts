import { decodeHeaderJson, HEADER_PAYMENT_SIGNATURE } from "@pq402xyz/sdk";
import { optionsResponse } from "@/lib/cors";
import { termsFor } from "@/lib/pay-checkout";
import { checkoutUrl, paidResponse, pathId, payRoute, readBody, shareMainnet, sweepLater, termsResponse } from "@/lib/pay-http";
import { isObject, onlyFields, type Fields } from "@/lib/pay-input";
import { invalid } from "@/lib/pay-refusal";
import { CHECKOUT_ID, PAY_LIMITS } from "@/lib/pay-rules";
import { mustLoad, settlePayment } from "@/lib/pay-settle";
import { isMainnet } from "@/lib/pay-chain";
import { clientIp, payRateLimiter } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

type Context = { params: Promise<{ id: string }> };

/** HTTP 402 with the terms. A payment in the header is settled here too. */
export async function GET(request: Request, context: Context) {
  return handle(request, context);
}

/** Without a payment, the answer is 402 with the terms for exactly this order. With one, it settles straight to the seller. */
export async function POST(request: Request, context: Context) {
  return handle(request, context);
}

async function handle(request: Request, { params }: Context): Promise<Response> {
  return payRoute(request, payRateLimiter, async () => {
    const id = pathId((await params).id, CHECKOUT_ID);
    const body = await readBody(request, PAY_LIMITS.payBody);
    const { paymentPayload, ...fields } = withHeader(request, body);
    onlyFields(fields, ["promoCode", "customer", "credit", "orderDigest", "kemPublicKey", "fulfillmentClaim"]);
    if (isMainnet((await mustLoad(id)).value.terms.network)) shareMainnet();
    if (paymentPayload === undefined) {
      const terms = await termsFor(id, body, checkoutUrl(request, id), clientIp(request));
      await sweepLater();
      return termsResponse(request, terms);
    }
    // They are part of the order, which was priced before. Taking them here too would leave open which of the two counts.
    if (fields.promoCode !== undefined || fields.customer !== undefined || fields.kemPublicKey !== undefined) throw invalid("order_digest_required", "Send promoCode, customer and kemPublicKey first, without a payment. Then pay with the orderDigest from the answer.");
    return paidResponse(request, await settlePayment(id, { paymentPayload, orderDigest: fields.orderDigest, credit: fields.credit, fulfillmentClaim: fields.fulfillmentClaim }, checkoutUrl(request, id)));
  }, { paid: true });
}

/** A payment arrives in the header, as `paymentPayload` in the body, or as the whole body, as it can at any PQ402 paywall. */
function withHeader(request: Request, body: Fields | null): Fields {
  const header = request.headers.get(HEADER_PAYMENT_SIGNATURE) ?? request.headers.get("X-PAYMENT");
  if (header && header !== "body") {
    let payment: unknown;
    try { payment = decodeHeaderJson<unknown>(header); } catch { payment = null; }
    if (!isObject(payment)) throw invalid("invalid_payment", "The payment in the header can’t be read.");
    return { ...body, paymentPayload: payment };
  }
  if (body && "payload" in body && "accepted" in body) return { paymentPayload: body };
  return body ?? {};
}
