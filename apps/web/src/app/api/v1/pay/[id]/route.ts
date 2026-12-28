import { type CheckoutNetwork } from "@pq402xyz/sdk";
import { optionsResponse } from "@/lib/cors";
import { finalRefusal } from "@/lib/pay-charged";
import { termsFor } from "@/lib/pay-checkout";
import { checkoutUrl, paidResponse, pathId, payRoute, readPaidRequest, shareMainnet, sweepLater, termsResponse } from "@/lib/pay-http";
import { onlyFields } from "@/lib/pay-input";
import { invalid } from "@/lib/pay-refusal";
import { CHECKOUT_ID } from "@/lib/pay-rules";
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
    const { offered, ...read } = await readPaidRequest(request);
    let network: CheckoutNetwork | null = null;
    let sendable: string | null = null;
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
      return paidResponse(request, await settlePayment(id, { paymentPayload: offered, orderDigest: fields.orderDigest, credit: fields.credit, fulfillmentClaim: fields.fulfillmentClaim }, checkoutUrl(request, id), (transaction) => { sendable = transaction; }));
    } catch (error) {
      throw await finalRefusal(error, network, offered, sendable);
    }
  }, { paid: true });
}
