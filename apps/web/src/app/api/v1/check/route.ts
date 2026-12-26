import { lookupExposure } from "@/lib/check-lookup";
import { json, optionsResponse } from "@/lib/cors";
import { parseAddress } from "@/lib/exposure";
import { checkRateLimiter, clientIp, rateLimitExceeded } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

/** The address arrives in the body, so a check stays out of access logs. Opening a report's own link, /check/<address>, doesn't. */
export async function POST(request: Request) {
  const mine = checkRateLimiter.check(clientIp(request));
  if (!mine.allowed) return limited(mine.retryAfterSeconds, request);
  let address: string | null, history: boolean;
  try {
    const body = (await request.json()) as { address?: unknown; history?: unknown } | null;
    address = parseAddress(body?.address);
    history = body?.history !== false;
  } catch {
    return json({ error: "invalid_json" }, 400, undefined, request);
  }
  if (!address) return json({ error: "invalid_address" }, 400, undefined, request);

  const result = await lookupExposure(address, history);
  if ("retryAfterSeconds" in result) return limited(result.retryAfterSeconds, request);
  return json(result, 200, { "Cache-Control": "no-store" }, request);
}

function limited(retryAfterSeconds: number, request: Request) {
  const { body, headers } = rateLimitExceeded(retryAfterSeconds);
  return json(body, 429, headers, request);
}
