import { optionsResponse } from "@/lib/cors";
import { bearerToken, createSession, publicCheckout, tidy } from "@/lib/pay-checkout";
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

/** Creates a checkout that can be paid once. With an `Idempotency-Key`, sending the same request again gives the same session. */
export async function POST(request: Request) {
  return payRoute(request, payCreateRateLimiter, async () => {
    const token = bearerToken(request);
    const { checkout, merchantToken } = await createSession(await mustReadBody(request, PAY_LIMITS.createBody), token, clientIp(request), request.headers.get("idempotency-key"));
    const session = publicCheckout(checkout, payOrigin(request));
    await later(() => tidy(checkout.value.account, null), "Tidying up");
    return { ok: true, session, ...(merchantToken && { merchantToken }), url: session.url, endpoint: session.endpoint };
  }, { status: 201 });
}
