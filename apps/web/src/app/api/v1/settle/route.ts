import { getFacilitator } from "@/lib/facilitator";
import { json, optionsResponse } from "@/lib/cors";
import { readBody } from "@/lib/paid";
import { bridgeTotalLimiter, clientIp, rateLimitExceeded, settleRateLimiter, standardRateLimiter, type RateLimitResult } from "@/lib/rate-limit";
import { NETWORK_MAINNET_BRIDGE, type FacilitatorRequest } from "@pq402xyz/sdk";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** More than any paywall of the SDK takes from a buyer, with the terms on top. */
const MAX_BODY_BYTES = 131_072;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

/** Also carries the reason that a paywall reads, so a payer with a Mainnet payment knows to try again. */
function tooMany(limited: RateLimitResult, request: Request) {
  const { body, headers } = rateLimitExceeded(limited.retryAfterSeconds);
  return json({ ...body, success: false, errorReason: "rate_limited", transaction: "", network: "" }, 429, headers, request);
}

export async function POST(request: Request) {
  const limited = settleRateLimiter.check(clientIp(request));
  if (!limited.allowed) return tooMany(limited, request);
  const unreadable = (errorReason: string, status = 400) => json({ success: false, errorReason, transaction: "", network: "" }, status, undefined, request);
  let body: FacilitatorRequest;
  try {
    const text = await readBody(request, MAX_BODY_BYTES);
    if (text === null) return unreadable("body_too_large", 413);
    body = JSON.parse(text) as FacilitatorRequest;
  } catch {
    return unreadable("invalid_json");
  }
  // JSON, but the facilitator can't look inside it.
  if (body === null) return unreadable("invalid_payload");
  if (body.paymentRequirements?.network === NETWORK_MAINNET_BRIDGE) {
    const shared = bridgeTotalLimiter.check("all");
    if (!shared.allowed) return tooMany(shared, request);
  }
  const facilitator = getFacilitator();
  if (facilitator.exact && body.paymentRequirements?.network === facilitator.exact.network) {
    const own = standardRateLimiter.check(clientIp(request));
    if (!own.allowed) return tooMany(own, request);
  }
  const result = await facilitator.settle(body);
  if (!result.success && result.errorReason === "rate_limited") return tooMany({ allowed: false, retryAfterSeconds: 60 }, request);
  return json(result, result.success ? 200 : 400, undefined, request);
}
