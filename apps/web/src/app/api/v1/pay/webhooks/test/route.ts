import { optionsResponse } from "@/lib/cors";
import { bearerToken, ownCheckout } from "@/lib/pay-checkout";
import { mustReadBody, pathId, payRoute } from "@/lib/pay-http";
import { onlyFields } from "@/lib/pay-input";
import { CHECKOUT_ID } from "@/lib/pay-rules";
import { testWebhook } from "@/lib/pay-webhook";
import { payWebhookRateLimiter } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

/** Sends a real signed test event to the webhook of one of the seller's checkouts. */
export async function POST(request: Request) {
  return payRoute(request, payWebhookRateLimiter, async () => {
    const body = await mustReadBody(request, 1_024);
    onlyFields(body, ["checkoutId"]);
    return testWebhook((await ownCheckout(bearerToken(request), pathId(String(body.checkoutId), CHECKOUT_ID))).value);
  });
}
