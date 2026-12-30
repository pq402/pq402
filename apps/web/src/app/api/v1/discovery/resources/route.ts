import { json, optionsResponse } from "@/lib/cors";
import { discoverResources } from "@/lib/discovery";
import { getFacilitator, getSupportedNow } from "@/lib/facilitator";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

export async function GET(request: Request) {
  return json(discoverResources(getFacilitator(), new URL(request.url).searchParams, await getSupportedNow()), 200, undefined, request);
}
