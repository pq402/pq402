import { decodeHeaderJson, HEADER_PAYMENT_SIGNATURE, type CheckoutNetwork } from "@pq402xyz/sdk";
import { optionsResponse } from "@/lib/cors";
import { UNREADABLE, withTrueCharge } from "@/lib/pay-charged";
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
    const { offered, ...read } = await readRequest(request);
    let network: CheckoutNetwork | null = null;
    try {
      const id = pathId((await params).id, CHECKOUT_ID);
      ({ network } = (await mustLoad(id)).value.terms);
      if (isMainnet(network)) shareMainnet();
      if ("problem" in read) throw read.problem;
      const { body, fields } = read;
      onlyFields(fields, ["promoCode", "customer", "credit", "orderDigest", "kemPublicKey", "fulfillmentClaim"]);
      if (offered === undefined) {
        const terms = await termsFor(id, body, checkoutUrl(request, id), clientIp(request));
        await sweepLater();
        return termsResponse(request, terms);
      }
      // They are part of the order, which was priced before. Taking them here too would leave open which of the two counts.
      if (fields.promoCode !== undefined || fields.customer !== undefined || fields.kemPublicKey !== undefined) throw invalid("order_digest_required", "Send promoCode, customer and kemPublicKey first, without a payment. Then pay with the orderDigest from the answer.");
      return paidResponse(request, await settlePayment(id, { paymentPayload: offered, orderDigest: fields.orderDigest, credit: fields.credit, fulfillmentClaim: fields.fulfillmentClaim }, checkoutUrl(request, id)));
    } catch (error) {
      throw await withTrueCharge(error, network, offered);
    }
  }, { paid: true });
}

type ReadRequest = { offered: unknown } & ({ body: Fields | null; fields: Fields } | { problem: unknown });
/** `offered` is the payment. A problem is thrown later, once the checkout says whether real money can be in question. */
async function readRequest(request: Request): Promise<ReadRequest> {
  try {
    const body = await readBody(request, PAY_LIMITS.payBody);
    const { paymentPayload: offered, ...fields } = withHeader(request, body);
    return { offered, body, fields };
  } catch (problem) { return { offered: UNREADABLE, problem }; }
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
