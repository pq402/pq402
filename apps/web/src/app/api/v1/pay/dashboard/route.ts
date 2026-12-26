import { optionsResponse } from "@/lib/cors";
import { bearerToken } from "@/lib/pay-checkout";
import { merchantView, publicView } from "@/lib/pay-dashboard";
import { payOrigin, payRoute, sweepLater } from "@/lib/pay-http";
import { payReadRateLimiter } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

/** With the merchant token, the seller's own view. With a wallet address, only what is public anyway. */
export async function GET(request: Request) {
  return payRoute(request, payReadRateLimiter, async () => {
    const { searchParams } = new URL(request.url);
    const [wallet, cursor] = [searchParams.get("wallet"), searchParams.get("cursor")];
    await sweepLater();
    return wallet !== null ? publicView(wallet, cursor) : merchantView(bearerToken(request), cursor, payOrigin(request));
  });
}
