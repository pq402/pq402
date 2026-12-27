import { optionsResponse } from "@/lib/cors";
import { pathId, payRoute } from "@/lib/pay-http";
import { DIGEST } from "@/lib/pay-rules";
import { fulfillmentOf } from "@/lib/pay-settle";
import { payReadRateLimiter } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

/** What the payment unlocked, encrypted to the key that its buyer made before paying. Without that key it says nothing. */
export async function GET(request: Request, { params }: { params: Promise<{ receiptId: string }> }) {
  return payRoute(request, payReadRateLimiter, async () => {
    const id = pathId((await params).receiptId, DIGEST, "receipt_not_found");
    return { ok: true, id, envelope: await fulfillmentOf(id) };
  });
}
