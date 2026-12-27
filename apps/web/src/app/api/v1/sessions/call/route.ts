import { optionsResponse } from "@/lib/cors";
import { sessionCallRateLimiter } from "@/lib/rate-limit";
import { sessionCall, sessionRoute } from "@/lib/session-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

export async function POST(request: Request) {
  return sessionRoute(request, sessionCallRateLimiter, ["endpoint", "input", "voucher", "kemPublicKey"], 16_384, sessionCall);
}
