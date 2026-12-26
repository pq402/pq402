import { optionsResponse } from "@/lib/cors";
import { pathId, payRoute, shareMainnet } from "@/lib/pay-http";
import { loadQr, qrStatus } from "@/lib/pay-qr";
import { QR_ID } from "@/lib/pay-rules";
import { payReadRateLimiter } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

/** Looks for the phone's payment on Mainnet and settles it. The checkout page asks every few seconds. */
export async function GET(request: Request, { params }: { params: Promise<{ attemptId: string }> }) {
  return payRoute(request, payReadRateLimiter, async () => {
    const id = pathId((await params).attemptId, QR_ID, "qr_not_found");
    const { value } = await loadQr(id);
    if (value.handed && !value.receiptId) shareMainnet();
    return qrStatus(id);
  });
}
