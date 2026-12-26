import type { CheckoutReceipt } from "@pq402xyz/sdk";
import { optionsResponse } from "@/lib/cors";
import { pathId, payRoute } from "@/lib/pay-http";
import { parse } from "@/lib/pay-records";
import { orElse, PayRefusal, storeDown } from "@/lib/pay-refusal";
import { DIGEST } from "@/lib/pay-rules";
import { payKeys, read } from "@/lib/pay-store";
import { payReadRateLimiter } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

/** Public and permanent: the order and the signed receipt. Whoever has the ID can read it. */
export async function GET(request: Request, { params }: { params: Promise<{ receiptId: string }> }) {
  return payRoute(request, payReadRateLimiter, async () => {
    const id = pathId((await params).receiptId, DIGEST, "receipt_not_found");
    const found = parse<CheckoutReceipt>((await orElse(read([payKeys.receipt(id)]), storeDown))[0]);
    if (!found) throw new PayRefusal(404, "receipt_not_found", "There is no such receipt.");
    return { ok: true, ...found.value };
  });
}
