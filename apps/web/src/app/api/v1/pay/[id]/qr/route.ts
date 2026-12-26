import { optionsResponse } from "@/lib/cors";
import { checkoutUrl, mustReadBody, pathId, payOrigin, payRoute, shareMainnet } from "@/lib/pay-http";
import { onlyFields } from "@/lib/pay-input";
import { createQr } from "@/lib/pay-qr";
import { CHECKOUT_ID } from "@/lib/pay-rules";
import { clientIp, payRateLimiter } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

/** Makes a QR code for a phone wallet, for an order that the checkout page has authorized with its ML-DSA-65 key. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return payRoute(request, payRateLimiter, async () => {
    const id = pathId((await params).id, CHECKOUT_ID);
    const body = await mustReadBody(request, 32_768);
    onlyFields(body, ["orderDigest", "authorization"]);
    shareMainnet();
    return createQr(id, body, checkoutUrl(request, id), payOrigin(request), clientIp(request));
  }, { status: 201 });
}
