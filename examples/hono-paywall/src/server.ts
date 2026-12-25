import { serve } from "@hono/node-server";
import { PQ402_API_BASE, withPq402Paywall } from "@pq402xyz/sdk";
import { Hono } from "hono";

const payTo = process.env.PQ402_PAY_TO;
if (!payTo) throw new Error("Set PQ402_PAY_TO to the Solana address that should be paid");

const report = withPq402Paywall(
  // Runs only after the payment has settled.
  (_request, { settle }) =>
    Response.json({ report: "Paid content from Hono", transaction: settle.transaction }),
  {
    priceLamports: 1_000_000, // 0.001 SOL
    payTo,
    facilitatorUrl: process.env.FACILITATOR_URL ?? PQ402_API_BASE,
    description: "Hono example report",
  },
);

const app = new Hono();

// GET returns the price. POST carries the payment, which is too large for a header.
app.on(["GET", "POST"], "/report", (c) => report(c.req.raw));

const port = Number(process.env.PORT ?? 3002);
serve({ fetch: app.fetch, port }, () => console.log(`http://localhost:${port}/report`));
