import { createPaywall, encodeHeaderJson, HEADER_PAYMENT_REQUIRED, type PaymentPayload, type PaymentRequired, type SignedSessionOpen } from "@pq402xyz/sdk";
import { optionsResponse, withCors } from "@/lib/cors";
import { sessionOpenRateLimiter } from "@/lib/rate-limit";
import { isCap, openSession, SessionRefusal, sessionTerms } from "@/lib/session";
import { depositFacilitator } from "@/lib/session-deposit";
import { isObject, sessionRoute, signedMessage } from "@/lib/session-http";
import { SESSION_LIMITS } from "@/lib/session-rules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

/** Without a payment the answer is 402 with the terms. With one, it settles the deposit and opens the session. */
export async function POST(request: Request) {
  return sessionRoute(request, sessionOpenRateLimiter, ["cap", "open", "paymentPayload"], 65_536, async ({ cap, open, paymentPayload }) => {
    if (open === undefined && paymentPayload === undefined) return askForDeposit(request, cap);
    if (cap !== undefined) throw new SessionRefusal(400, "invalid_request", "With a payment, the cap is the one in the signed open request.");
    if (!isObject(paymentPayload) || !isObject(paymentPayload.accepted) || !isObject(paymentPayload.payload) || typeof paymentPayload.payload.transaction !== "string") {
      throw new SessionRefusal(400, "invalid_payment", "paymentPayload is missing or malformed.");
    }
    return openSession(signedMessage<SignedSessionOpen>(open, "invalid_open"), paymentPayload as unknown as PaymentPayload, resource(request));
  });
}

/** What the terms and the receipt name. */
function resource(request: Request): string {
  const url = new URL(request.url);
  return `${url.origin}${url.pathname}`;
}

async function askForDeposit(request: Request, cap: unknown = String(SESSION_LIMITS.minCap)): Promise<Response> {
  if (!isCap(cap)) throw new SessionRefusal(400, "invalid_cap", `cap must be a string of lamports from ${SESSION_LIMITS.minCap} to ${SESSION_LIMITS.maxCap}.`);
  const paywall = createPaywall({ priceLamports: cap, description: "Deposit for a PQ402 agent session", facilitator: depositFacilitator() });
  // Only the address goes in. A payment in a header has no signed open request, so it must not settle.
  const response = await paywall(new Request(resource(request), { method: "POST" }), () => { throw new Error("Unpaid"); });
  const terms = (await response.json()) as PaymentRequired;
  const required = { ...terms, accepts: terms.accepts.map((item) => ({ ...item, extra: { ...item.extra, session: sessionTerms() } })) };
  return withCors(Response.json(required, { status: 402, headers: { "Cache-Control": "no-store", [HEADER_PAYMENT_REQUIRED]: encodeHeaderJson(required) } }), request);
}
