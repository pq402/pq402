import { optionsResponse } from "@/lib/cors";
import { bearerToken, knownAccount } from "@/lib/pay-checkout";
import { mustReadBody, pathId, payRoute } from "@/lib/pay-http";
import { onlyFields } from "@/lib/pay-input";
import { DIGEST } from "@/lib/pay-rules";
import { retryWebhook } from "@/lib/pay-webhook";
import { payWebhookRateLimiter } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

/** Sends the event of a settled payment again, with the same event ID. */
export async function POST(request: Request) {
  return payRoute(request, payWebhookRateLimiter, async () => {
    const body = await mustReadBody(request, 1_024);
    onlyFields(body, ["paymentId"]);
    const account = await knownAccount(bearerToken(request));
    return { ok: true, webhook: await retryWebhook(account, pathId(String(body.paymentId), DIGEST, "payment_not_found")) };
  });
}
