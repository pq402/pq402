import { nextPaywall, PQ402_API_BASE } from "@pq402xyz/sdk";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Created on the first request, so `next build` does not need PQ402_PAY_TO.
let paywall: ((request: Request) => Promise<Response>) | undefined;

function handler(request: Request): Promise<Response> {
  const payTo = process.env.PQ402_PAY_TO;
  if (!payTo) throw new Error("Set PQ402_PAY_TO to the Solana address that should be paid");
  paywall ??= nextPaywall(
    // Runs only after the payment has settled.
    (_request, { settle }) =>
      Response.json({ report: "Paid content from Next.js", transaction: settle.transaction }),
    {
      priceLamports: 1_000_000, // 0.001 SOL
      payTo,
      facilitatorUrl: process.env.FACILITATOR_URL ?? PQ402_API_BASE,
      description: "Next.js example report",
    },
  );
  return paywall(request);
}

// GET returns the price. POST carries the payment, which is too large for a header.
export const GET = handler;
export const POST = handler;
