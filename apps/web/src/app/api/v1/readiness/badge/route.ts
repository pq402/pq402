import { corsHeaders, json, optionsResponse } from "@/lib/cors";
import { badgeRateLimiter, clientIp, rateLimitExceeded } from "@/lib/rate-limit";
import { latestScore } from "@/lib/readiness";
import { readinessBadge } from "@/lib/readiness-badge";
import { parseRepo } from "@/lib/readiness-github";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

/** An image for a README. It shows the newest known score, and never starts a scan. */
export async function GET(request: Request) {
  const { allowed, retryAfterSeconds } = badgeRateLimiter.check(clientIp(request));
  if (!allowed) {
    const { body, headers } = rateLimitExceeded(retryAfterSeconds);
    return json(body, 429, headers, request);
  }
  const repo = parseRepo(new URL(request.url).searchParams.get("repo"));
  if (!repo) return json({ ok: false, error: "invalid_repo", message: "Use ?repo=owner/name." }, 400, undefined, request);
  return new Response(readinessBadge(await latestScore(repo)), {
    headers: {
      ...corsHeaders(request),
      "content-type": "image/svg+xml; charset=utf-8",
      "cache-control": "public, max-age=3600",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "x-content-type-options": "nosniff",
    },
  });
}
