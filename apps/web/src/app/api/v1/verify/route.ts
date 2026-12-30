import { getFacilitator } from "@/lib/facilitator";
import { json, optionsResponse } from "@/lib/cors";
import { readBody } from "@/lib/paid";
import { bridgeTotalLimiter, clientIp, rateLimitExceeded, standardRateLimiter, verifyRateLimiter, type RateLimitResult } from "@/lib/rate-limit";
import { NETWORK_MAINNET_BRIDGE, type FacilitatorRequest } from "@pq402xyz/sdk";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** A Mainnet payment may need a while to become final. */
export const maxDuration = 60;

/** More than any paywall of the SDK takes from a buyer, with the terms on top. */
const MAX_BODY_BYTES = 131_072;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

/** Also carries the reason that a paywall reads, so a payer with a Mainnet payment knows to try again. */
function tooMany(limited: RateLimitResult, request: Request) {
  const { body, headers } = rateLimitExceeded(limited.retryAfterSeconds);
  return json({ ...body, isValid: false, invalidReason: "rate_limited" }, 429, headers, request);
}

export async function POST(request: Request) {
  const limited = verifyRateLimiter.check(clientIp(request));
  if (!limited.allowed) return tooMany(limited, request);
  let body: FacilitatorRequest;
  try {
    const text = await readBody(request, MAX_BODY_BYTES);
    if (text === null) return json({ isValid: false, invalidReason: "body_too_large" }, 413, undefined, request);
    body = JSON.parse(text) as FacilitatorRequest;
  } catch {
    return json({ isValid: false, invalidReason: "invalid_json" }, 400, undefined, request);
  }
  // JSON, but the facilitator can't look inside it.
  if (body === null) return json({ isValid: false, invalidReason: "invalid_payload" }, 400, undefined, request);
  if (body.paymentRequirements?.network === NETWORK_MAINNET_BRIDGE) {
    const shared = bridgeTotalLimiter.check("all");
    if (!shared.allowed) return tooMany(shared, request);
  }
  const facilitator = getFacilitator();
  if (facilitator.exact && body.paymentRequirements?.network === facilitator.exact.network) {
    const own = standardRateLimiter.check(clientIp(request));
    if (!own.allowed) return tooMany(own, request);
  }
  const result = await facilitator.verify(body);
  if (!result.isValid && result.invalidReason === "rate_limited") return tooMany({ allowed: false, retryAfterSeconds: 60 }, request);
  return json(result, result.isValid ? 200 : 400, undefined, request);
}
