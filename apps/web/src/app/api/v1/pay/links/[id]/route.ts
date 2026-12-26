import { optionsResponse } from "@/lib/cors";
import { bearerToken, publicCheckout, setLinkStatus } from "@/lib/pay-checkout";
import { mustReadBody, pathId, payOrigin, payRoute } from "@/lib/pay-http";
import { onlyFields } from "@/lib/pay-input";
import { LINK_ID } from "@/lib/pay-rules";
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

/** Pauses or resumes a link. Nothing else about it can be changed, not even with the merchant token. */
export async function POST(request: Request, { params }: Context) {
  return payRoute(request, payReadRateLimiter, async () => {
    const id = pathId((await params).id, LINK_ID);
    const body = await mustReadBody(request, 1_024);
    onlyFields(body, ["status"]);
    return { ok: true, link: publicCheckout(await setLinkStatus(bearerToken(request), id, body.status), payOrigin(request)) };
  });
}
