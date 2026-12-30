import { AIRDROP_LAMPORTS_MAX, base58Decode } from "@pq402xyz/sdk";
import { getFacilitator } from "@/lib/facilitator";
import { json, optionsResponse } from "@/lib/cors";
import { clientIp, faucetRateLimiter, rateLimitExceeded } from "@/lib/rate-limit";
import { testNetwork } from "@/lib/test-network";
import { TEST_NETWORK_WORDS } from "@/lib/test-network-rules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function isAddress(value: unknown): value is string {
  try {
    // 32 bytes are at most 44 characters, and decoding takes much longer for long text.
    return typeof value === "string" && value.length <= 44 && base58Decode(value).length === 32;
  } catch {
    return false;
  }
}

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
  if (!isAddress(body.address)) {
    return json({ error: "invalid_address", message: "address must be 32 bytes in base58" }, 400, undefined, request);
  }
  const lamports = body.lamports ?? 1_000_000_000;
  if (!Number.isInteger(lamports) || lamports <= 0 || lamports > AIRDROP_LAMPORTS_MAX) {
    return json(
      { error: `lamports must be an integer between 1 and ${AIRDROP_LAMPORTS_MAX}` },
      400,
      undefined,
      request,
    );
  }
  // Every free tool starts here, so this is where they all learn that there is nothing to try again.
  const network = await testNetwork();
  if (network !== "up") {
    const { title, text } = TEST_NETWORK_WORDS[network];
    return json({ error: "faucet_unavailable", message: `${title}. ${text}` }, 503, undefined, request);
  }
  try {
    const result = await getFacilitator().faucet(body.address, lamports);
    return json(result, 200, undefined, request);
  } catch (error) {
    // What went wrong can name servers and internals, so it stays in our log.
    console.error("[pq402] The faucet failed:", error);
    return json({ error: "faucet_unavailable", message: "The test network’s faucet didn’t confirm the test SOL. Try again in a minute." }, 503, undefined, request);
  }
}
