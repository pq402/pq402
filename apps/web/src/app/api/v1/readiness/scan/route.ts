import { json, optionsResponse } from "@/lib/cors";
import { clientIp, readinessRateLimiter } from "@/lib/rate-limit";
import { ReadinessLimit, scanRepo } from "@/lib/readiness";
import { parseRepo, ReadinessProblem } from "@/lib/readiness-github";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY = 1_024;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

/** Scans a public GitHub repository with the rules of `pq402 scan`. Its code is read in memory, and never run. */
export async function POST(request: Request) {
  const visitor = clientIp(request);
  try {
    const { allowed, retryAfterSeconds } = readinessRateLimiter.check(visitor);
    if (!allowed) throw new ReadinessLimit(retryAfterSeconds);
    return json(await scanRepo(await readRepo(request), visitor), 200, { "Cache-Control": "no-store" }, request);
  } catch (error) {
    const problem = error instanceof ReadinessProblem ? error : new ReadinessProblem("github_unavailable", 502, "The scan didn’t finish. Try again in a minute.");
    const wait = problem instanceof ReadinessLimit ? problem.retryAfterSeconds : null;
    return json(
      { ok: false, error: problem.code, message: problem.message, ...(wait !== null && { retryAfterSeconds: wait }) },
      problem.status,
      { "Cache-Control": "no-store", ...(wait !== null && { "Retry-After": String(wait) }) },
      request,
    );
  }
}

async function readRepo(request: Request): Promise<string> {
  const large = () => new ReadinessProblem("body_too_large", 413, "The request is over 1,024 bytes.");
  if (Number(request.headers.get("content-length")) > MAX_BODY) throw large();
  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY) throw large();
    body = JSON.parse(text);
  } catch (error) {
    throw error instanceof ReadinessProblem ? error : new ReadinessProblem("invalid_json", 400, "Send JSON such as {\"repo\": \"owner/name\"}.");
  }
  const repo = parseRepo((body as { repo?: unknown } | null)?.repo);
  if (!repo) throw new ReadinessProblem("invalid_repo", 400, "Use owner/name or https://github.com/owner/name, for a public repository.");
  return repo;
}
