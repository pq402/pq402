import { json, optionsResponse } from "@/lib/cors";
import { getFacilitator, getSupportedNow } from "@/lib/facilitator";
import { wellKnown } from "@/lib/well-known";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

/** A receiver that pins the key from here should still keep its own copy, and not read it anew for each webhook. */
export async function GET(request: Request) {
  const supported = await getSupportedNow();
  return json(wellKnown({ keys: getFacilitator().keys, getSupported: () => supported }), 200, { "cache-control": "public, max-age=300" }, request);
}
