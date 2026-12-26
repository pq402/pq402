import { optionsResponse } from "@/lib/cors";
import { bearerToken, createLink, publicCheckout, tidy } from "@/lib/pay-checkout";
import { mustReadBody, payOrigin, payRoute } from "@/lib/pay-http";
import { later } from "@/lib/pay-later";
import { PAY_LIMITS } from "@/lib/pay-rules";
import { clientIp, payCreateRateLimiter } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

/** Creates a reusable payment link. The money goes straight to the seller's wallets. */
export async function POST(request: Request) {
  return payRoute(request, payCreateRateLimiter, async () => {
    const token = bearerToken(request);
    const { checkout, merchantToken } = await createLink(await mustReadBody(request, PAY_LIMITS.createBody), token, clientIp(request));
    const link = publicCheckout(checkout, payOrigin(request));
    await later(() => tidy(checkout.value.account, checkout.value.terms.payTo), "Tidying up");
    return { ok: true, link, ...(merchantToken && { merchantToken }), url: link.url, endpoint: link.endpoint };
  }, { status: 201 });
}
