import type { SignedSessionVoucher } from "@pq402xyz/sdk";
import { optionsResponse } from "@/lib/cors";
import { sessionCallRateLimiter } from "@/lib/rate-limit";
import { callSession, SessionRefusal } from "@/lib/session";
import { isObject, sessionMessage, sessionRoute } from "@/lib/session-http";
import { isSessionEndpoint, SESSION_ENDPOINTS } from "@/lib/session-rules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

export async function POST(request: Request) {
  return sessionRoute(request, sessionCallRateLimiter, ["endpoint", "input", "voucher"], 16_384, async ({ endpoint, input = {}, voucher }) => {
    if (!isSessionEndpoint(endpoint)) throw new SessionRefusal(400, "unknown_endpoint", `endpoint must be one of ${Object.keys(SESSION_ENDPOINTS).join(", ")}.`);
    if (!isObject(input)) throw new SessionRefusal(400, "invalid_input", "input must be an object.");
    return callSession(endpoint, input, sessionMessage<SignedSessionVoucher>(voucher, "invalid_voucher"));
  });
}
