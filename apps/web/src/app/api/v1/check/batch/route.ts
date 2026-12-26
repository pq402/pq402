import { BATCH_BYTES, batchCost, checkBatch, parseBatch } from "@/lib/check-batch";
import { json, optionsResponse } from "@/lib/cors";
import { mainnetRpc } from "@/lib/exposure";
import { checkRateLimiter, checkTotalLimiter, clientIp, rateLimitExceeded } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

/** Up to 25 addresses with one Mainnet read. They're never stored or logged, not even in the cache that single checks use. */
export async function POST(request: Request) {
  const visitor = clientIp(request);
  const mine = checkRateLimiter.check(visitor);
  if (!mine.allowed) return limited(mine.retryAfterSeconds, request);

  if (Number(request.headers.get("content-length")) > BATCH_BYTES) return json({ error: "body_too_large" }, 413, undefined, request);
  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > BATCH_BYTES) return json({ error: "body_too_large" }, 413, undefined, request);
    body = JSON.parse(text);
  } catch {
    return json({ error: "invalid_json" }, 400, undefined, request);
  }
  const batch = parseBatch(body);
  if ("error" in batch) return json(batch, 400, undefined, request);

  // The first unit is already counted. Both limits are shared with single checks.
  const cost = batchCost(batch.addresses.length);
  const rest = cost > 1 ? checkRateLimiter.check(visitor, cost - 1) : mine;
  if (!rest.allowed) return limited(rest.retryAfterSeconds, request);
  const all = checkTotalLimiter.check("all", cost);
  if (!all.allowed) return limited(all.retryAfterSeconds, request);
  return json(await checkBatch(batch, mainnetRpc), 200, { "Cache-Control": "no-store" }, request);
}

function limited(retryAfterSeconds: number, request: Request) {
  const { body, headers } = rateLimitExceeded(retryAfterSeconds);
  return json(body, 429, headers, request);
}
