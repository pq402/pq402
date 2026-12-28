import { getFacilitator, getReplayProtection } from "@/lib/facilitator";
import { json, optionsResponse } from "@/lib/cors";
import { clientIp, rateLimitExceeded, statusRateLimiter } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_MS = 10_000;
/** A top-up can take 20 seconds. A reading that hangs longer is given up, so it can't block later visitors. */
const WAIT_MS = 30_000;
type Reading = { status: number; body: object };
let cached: { reading: Promise<Reading>; until: number } | null = null;

/**
 * One reading serves everyone for 10 seconds, and callers who arrive while it is being made wait for it.
 * A reading makes four calls to Edgenet and tops up the fee wallet when it runs low, so visitors must not each start one.
 */
function read(): Promise<Reading> {
  if (cached && Date.now() < cached.until) return cached.reading;
  const entry = {
    until: Date.now() + WAIT_MS,
    reading: Promise.all([getFacilitator().getStatus(), getReplayProtection()]).then(([status, replayProtection]) => ({ status: status.ok ? 200 : 503, body: { ...status, replayProtection } })),
  };
  cached = entry;
  // The 10 seconds start when the answer is there. A failed reading isn't kept.
  entry.reading.then(() => { entry.until = Date.now() + CACHE_MS; }, () => { if (cached === entry) cached = null; });
  return entry.reading;
}

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

export async function GET(request: Request) {
  const limited = statusRateLimiter.check(clientIp(request));
  if (!limited.allowed) {
    const { body, headers } = rateLimitExceeded(limited.retryAfterSeconds);
    return json(body, 429, { ...headers, "Cache-Control": "no-store" }, request);
  }
  const { status, body } = await read();
  // The host's cache is shared by all servers, so most requests never reach this code.
  return json(body, status, { "Cache-Control": status === 200 ? "public, max-age=0, s-maxage=10" : "no-store" }, request);
}
