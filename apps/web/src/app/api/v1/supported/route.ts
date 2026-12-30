import { getSupportedNow } from "@/lib/facilitator";
import { json, optionsResponse } from "@/lib/cors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

export async function GET(request: Request) {
  return json(await getSupportedNow(), 200, undefined, request);
}
