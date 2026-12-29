import { serve } from "@hono/node-server";
import { PQ402_API_BASE } from "@pq402xyz/sdk";
import { paywall, type PaywallVariables } from "@pq402xyz/sdk/hono";
import { Hono } from "hono";

const payTo = process.env.PQ402_PAY_TO;
if (!payTo) throw new Error("Set PQ402_PAY_TO to the Solana address that should be paid");

// PQ402_LOCAL_SIM=1 takes simulated money from `npx @pq402xyz/sdk dev` on this computer. Use it only in development.
const local = process.env.PQ402_LOCAL_SIM === "1";
if (local && process.env.NODE_ENV === "production") throw new Error("PQ402_LOCAL_SIM takes simulated money. Unset it in production");
if (local) console.warn("PQ402_LOCAL_SIM=1: this route takes simulated money, which has no value. Use it only in development.");

const app = new Hono<{ Variables: PaywallVariables }>();

// GET returns the price. POST carries the payment, which is too large for a header.
app.use(
  "/report",
  paywall({
    priceLamports: 1_000_000, // 0.001 SOL
    payTo,
    networks: [local ? "local-sim" : "solana-edgenet-pq"],
    facilitatorUrl: process.env.FACILITATOR_URL ?? (local ? "http://localhost:4020/api/v1" : PQ402_API_BASE),
    description: "Hono example report",
  }),
);

// Runs only after the payment has settled.
app.on(["GET", "POST"], "/report", (c) =>
  c.json({ report: "Paid content from Hono", transaction: c.get("payment").settle.transaction }),
);

const port = Number(process.env.PORT ?? 3002);
serve({ fetch: app.fetch, port }, () => console.log(`http://localhost:${port}/report`));
