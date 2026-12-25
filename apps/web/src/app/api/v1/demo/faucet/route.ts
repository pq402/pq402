import { AIRDROP_LAMPORTS_MAX } from "@pq402xyz/sdk";
import { getFacilitator } from "@/lib/facilitator";
import { json, optionsResponse } from "@/lib/cors";
import { clientIp, faucetRateLimiter, rateLimitExceeded } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

export async function POST(request: Request) {
  const limited = faucetRateLimiter.check(clientIp(request));
  if (!limited.allowed) {
    const limitedResponse = rateLimitExceeded(limited.retryAfterSeconds);
    return json(limitedResponse.body, 429, limitedResponse.headers, request);
  }
  let body: { address?: string; lamports?: number } | null;
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: "invalid_json" }, 400, undefined, request);
  }
  if (!body?.address) return json({ error: "address is required" }, 400, undefined, request);
  const lamports = body.lamports ?? 1_000_000_000;
  if (!Number.isInteger(lamports) || lamports <= 0 || lamports > AIRDROP_LAMPORTS_MAX) {
    return json(
      { error: `lamports must be an integer between 1 and ${AIRDROP_LAMPORTS_MAX}` },
      400,
      undefined,
      request,
    );
  }
  try {
    const result = await getFacilitator().faucet(body.address, lamports);
    return json(result, 200, undefined, request);
  } catch (error) {
    return json(
      { error: error instanceof Error ? error.message : "faucet_failed" },
      400,
      undefined,
      request,
    );
  }
}
