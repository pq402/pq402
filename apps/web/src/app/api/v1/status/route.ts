import { getFacilitator, getReplayProtection } from "@/lib/facilitator";
import { json, optionsResponse } from "@/lib/cors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

export async function GET(request: Request) {
  const [status, replayProtection] = await Promise.all([getFacilitator().getStatus(), getReplayProtection()]);
  return json({ ...status, replayProtection }, status.ok ? 200 : 503, undefined, request);
}
