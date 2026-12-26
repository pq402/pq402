import { optionsResponse } from "@/lib/cors";
import { bearerToken, ownCheckout, publicCheckout } from "@/lib/pay-checkout";
import { pathId, payOrigin, payRoute, sweepLater } from "@/lib/pay-http";
import { SESSION_ID } from "@/lib/pay-rules";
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
