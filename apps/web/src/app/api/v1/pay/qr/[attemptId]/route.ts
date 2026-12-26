import { optionsResponse } from "@/lib/cors";
import { mustReadBody, pathId, payOrigin, payRoute, shareMainnet } from "@/lib/pay-http";
import { loadQr, transactionFor } from "@/lib/pay-qr";
import { QR_ID } from "@/lib/pay-rules";
import { payReadRateLimiter } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

type Context = { params: Promise<{ attemptId: string }> };

/** The two requests of a Solana Pay transaction request. First the wallet asks who wants the money. */
export async function GET(request: Request, { params }: Context) {
  return payRoute(request, payReadRateLimiter, async () => {
    const { value } = await loadQr(pathId((await params).attemptId, QR_ID, "qr_not_found"));
    return { label: value.order.merchantName, icon: `${payOrigin(request)}/icons/icon-512.png` };
  });
}

/** Then it says who pays, and gets the transaction to sign. */
export async function POST(request: Request, { params }: Context) {
  return payRoute(request, payReadRateLimiter, async () => {
    const id = pathId((await params).attemptId, QR_ID, "qr_not_found");
    const { account } = await mustReadBody(request, 4_096);
    shareMainnet();
    return transactionFor(id, account);
  });
}
