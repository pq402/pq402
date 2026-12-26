import { PQ402_API_BASE } from "@pq402xyz/sdk";
import { withPaywall } from "@pq402xyz/sdk/next";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const handler = withPaywall(
  {
    priceLamports: 1_000_000, // 0.001 SOL
    payTo: process.env.PQ402_PAY_TO, // The Solana address that should be paid
    facilitatorUrl: process.env.FACILITATOR_URL ?? PQ402_API_BASE,
    description: "Next.js example report",
  },
  // Runs only after the payment has settled.
  (_request, { payment }) =>
    Response.json({ report: "Paid content from Next.js", transaction: payment.settle.transaction }),
);

// GET returns the price. POST carries the payment, which is too large for a header.
export const GET = handler;
export const POST = handler;
