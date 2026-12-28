import { json, optionsResponse } from "@/lib/cors";
import { getTreasury } from "@/lib/transparency";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

/** Takes no input. Vercel's cache answers most requests, so visitors cannot run up Mainnet lookups. */
export async function GET(request: Request) {
  try {
    return json(await getTreasury(), 200, { "Cache-Control": "public, max-age=0, s-maxage=60, stale-while-revalidate=300" }, request);
  } catch {
    return json({ error: "mainnet_unavailable" }, 503, { "Cache-Control": "no-store" }, request);
  }
}
