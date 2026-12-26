import type { SignedSessionClose } from "@pq402xyz/sdk";
import { optionsResponse } from "@/lib/cors";
import { sessionCloseRateLimiter } from "@/lib/rate-limit";
import { closeSession } from "@/lib/session";
import { sessionMessage, sessionRoute } from "@/lib/session-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

export async function POST(request: Request) {
  return sessionRoute(request, sessionCloseRateLimiter, ["close"], 16_384, async ({ close }) => closeSession(sessionMessage<SignedSessionClose>(close, "invalid_close")));
}
