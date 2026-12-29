import { nextPaywall } from "@pq402xyz/sdk";
import { DEMO_DESCRIPTION } from "@/lib/discovery";
import { demoPriceLamports, getFacilitator } from "@/lib/facilitator";
import { json, optionsResponse, withCors } from "@/lib/cors";
import { publicOrigin } from "@/lib/public-origin";
import { clientIp, protectedRateLimiter, rateLimitExceeded } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function OPTIONS(request: Request) {
  return optionsResponse(request);
}

async function handleProtected(request: Request) {
  const limited = protectedRateLimiter.check(clientIp(request));
  if (!limited.allowed) {
    const limitedResponse = rateLimitExceeded(limited.retryAfterSeconds);
    return json(limitedResponse.body, 429, limitedResponse.headers, request);
  }
  const origin = publicOrigin();
  const handler = nextPaywall(
    async (_request, context) =>
      Response.json({
        ok: true,
        resource: "pq402-demo",
        message: "Payment accepted. This is the PQ402 Edgenet demo resource.",
        transaction: context.settle.transaction,
        network: context.settle.network,
        receipt: context.settle.receipt,
      }),
    {
      priceLamports: demoPriceLamports(),
      description: DEMO_DESCRIPTION,
      facilitator: getFacilitator(),
      ...(origin !== null && { origin }),
    },
  );
  return withCors(await handler(request), request);
}

export async function GET(request: Request) {
  return handleProtected(request);
}

export async function POST(request: Request) {
  return handleProtected(request);
}
