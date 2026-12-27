import { optionsResponse } from "@/lib/cors";
import { bearerToken, changeCheckout, publicCheckout } from "@/lib/pay-checkout";
import { mustReadBody, pathId, payOrigin, payRoute } from "@/lib/pay-http";
import { onlyFields } from "@/lib/pay-input";
import { LINK_ID, PAY_LIMITS } from "@/lib/pay-rules";
import { mustLoad } from "@/lib/pay-settle";
import { payReadRateLimiter } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Context) {
  return payRoute(request, payReadRateLimiter, async () => {
    const id = pathId((await params).id, LINK_ID);
    return { ok: true, link: publicCheckout(await mustLoad(id), payOrigin(request)) };
  });
}

/** Pauses or resumes a link, or replaces what it unlocks. Nothing else about it can be changed, not even with the merchant token. */
export async function POST(request: Request, { params }: Context) {
  return payRoute(request, payReadRateLimiter, async () => {
    const id = pathId((await params).id, LINK_ID);
    const body = await mustReadBody(request, PAY_LIMITS.createBody);
    onlyFields(body, ["status", "fulfillment"]);
    return { ok: true, link: publicCheckout(await changeCheckout(bearerToken(request), id, body), payOrigin(request)) };
  });
}
