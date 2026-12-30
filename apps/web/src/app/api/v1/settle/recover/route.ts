import { getFacilitator } from "@/lib/facilitator";
import { json, optionsResponse } from "@/lib/cors";
import { readBody } from "@/lib/paid";
import { recoverCheckoutReceipt } from "@/lib/pay-recover";
import { clientIp, rateLimitExceeded, recoverMainnetTotalLimiter, recoverRateLimiter } from "@/lib/rate-limit";
import { NETWORK_MAINNET_BRIDGE, type FacilitatorRequest } from "@pq402xyz/sdk";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** A lost Mainnet receipt may have to be looked up on the chain. */
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };
/** What isn't here is wrong with the request itself: 400. */
const STATUS: Record<string, number> = { receipt_not_found: 404, receipt_unreadable: 410, body_too_large: 413, rate_limited: 429, settlement_unknown: 503, payment_store_unavailable: 503 };

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

/** Returns the receipt of a payment that `/settle` or a checkout took before. It settles nothing, so it has no `success` to be mistaken for one. */
export async function POST(request: Request) {
  const none = (errorReason: string, more: object = {}, headers: object = {}) =>
    json({ recovered: false, errorReason, transaction: "", network: "", ...more }, STATUS[errorReason] ?? 400, { ...NO_STORE, ...headers }, request);
  const tooMany = (retryAfterSeconds: number) => {
    const { body, headers } = rateLimitExceeded(retryAfterSeconds);
    return none("rate_limited", body, headers);
  };
  const limited = recoverRateLimiter.check(clientIp(request));
  if (!limited.allowed) return tooMany(limited.retryAfterSeconds);
  let body: FacilitatorRequest | null;
  try {
    const text = await readBody(request);
    if (text === null) return none("body_too_large");
    body = JSON.parse(text) as FacilitatorRequest | null;
  } catch {
    return none("invalid_json");
  }
  if (body === null) return none("invalid_payload");
  let wait = 0;
  // Counts only payments whose signature and terms are good, so junk can't use up what everyone shares.
  const admit = () => {
    if (body.paymentRequirements.network !== NETWORK_MAINNET_BRIDGE) return true;
    const shared = recoverMainnetTotalLimiter.check("all");
    if (!shared.allowed) wait = shared.retryAfterSeconds;
    return shared.allowed;
  };
  let result = await getFacilitator().recoverReceipt(body, { admit });
  if (wait > 0) return tooMany(wait);
  if (!result.recovered && result.errorReason === "receipt_not_found") result = await recoverCheckoutReceipt(body, result);
  return result.recovered ? json(result, 200, NO_STORE, request) : none(result.errorReason, result, STATUS[result.errorReason] === 503 ? { "Retry-After": "5" } : {});
}
