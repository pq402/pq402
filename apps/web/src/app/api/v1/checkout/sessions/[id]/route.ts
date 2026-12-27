import { optionsResponse } from "@/lib/cors";
import { bearerToken, changeCheckout, ownCheckout, publicCheckout } from "@/lib/pay-checkout";
import { mustReadBody, pathId, payOrigin, payRoute, sweepLater } from "@/lib/pay-http";
import { onlyFields } from "@/lib/pay-input";
import { PAY_LIMITS, SESSION_ID } from "@/lib/pay-rules";
import { mustLoad } from "@/lib/pay-settle";
import { payReadRateLimiter } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

/** Public, and with the merchant token also the seller's own order ID. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return payRoute(request, payReadRateLimiter, async () => {
    const id = pathId((await params).id, SESSION_ID);
    const token = bearerToken(request);
    const checkout = token === null ? await mustLoad(id) : await ownCheckout(token, id);
    await sweepLater();
    return { ok: true, session: publicCheckout(checkout, payOrigin(request)), ...(token !== null && { orderId: checkout.value.orderId }) };
  });
}

/** Replaces what the session unlocks, or removes it. Nothing else about a session can be changed. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return payRoute(request, payReadRateLimiter, async () => {
    const id = pathId((await params).id, SESSION_ID);
    const body = await mustReadBody(request, PAY_LIMITS.createBody);
    onlyFields(body, ["fulfillment"]);
    return { ok: true, session: publicCheckout(await changeCheckout(bearerToken(request), id, body), payOrigin(request)) };
  });
}
