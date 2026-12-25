import { json, optionsResponse } from "@/lib/cors";
import { readFeed } from "@/lib/feed";
import { clientIp, feedRateLimiter, rateLimitExceeded } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 10;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

/** The latest settlements. Vercel's cache answers most requests, so visitors cannot run up store traffic. */
export async function GET(request: Request) {
  const limited = feedRateLimiter.check(clientIp(request));
  if (!limited.allowed) {
    const { body, headers } = rateLimitExceeded(limited.retryAfterSeconds);
    return json(body, 429, { ...headers, "Cache-Control": "no-store" }, request);
  }
  const feed = await readFeed();
  return json(feed, 200, { "Cache-Control": feed.available ? "public, max-age=0, s-maxage=3, stale-while-revalidate=10" : "no-store" }, request);
}
