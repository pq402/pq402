import { PQ402_API_BASE } from "@pq402xyz/sdk";
import { withPaywall } from "@pq402xyz/sdk/next";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// PQ402_LOCAL_SIM=1 takes simulated money from `npx @pq402xyz/sdk dev` on this computer. Use it only in development.
const local = process.env.PQ402_LOCAL_SIM === "1";
if (local && process.env.NODE_ENV === "production") throw new Error("PQ402_LOCAL_SIM takes simulated money. Unset it in production");
if (local) console.warn("PQ402_LOCAL_SIM=1: this route takes simulated money, which has no value. Use it only in development.");

const handler = withPaywall(
  {
    priceLamports: 1_000_000, // 0.001 SOL
    payTo: process.env.PQ402_PAY_TO, // The Solana address that should be paid
    networks: [local ? "local-sim" : "solana-edgenet-pq"],
    facilitatorUrl: process.env.FACILITATOR_URL ?? (local ? "http://localhost:4020/api/v1" : PQ402_API_BASE),
    description: "Next.js example report",
  },
  // Runs only after the payment has settled.
  (_request, { payment }) =>
    Response.json({ report: "Paid content from Next.js", transaction: payment.settle.transaction }),
);

// GET returns the price. POST carries the payment, which is too large for a header.
export const GET = handler;
export const POST = handler;
