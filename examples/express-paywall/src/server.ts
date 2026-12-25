import express from "express";
import { expressPaywall, PQ402_API_BASE } from "@pq402xyz/sdk";

const payTo = process.env.PQ402_PAY_TO;
if (!payTo) throw new Error("Set PQ402_PAY_TO to the Solana address that should be paid");

const app = express();

// Quantum-safe payments are too large for a header, so they arrive as a JSON body.
app.use(express.json());

const report = expressPaywall(
  // Runs only after the payment has settled. Return the data; the paywall sends it.
  () => ({ report: "Paid content from Express" }),
  {
    priceLamports: 1_000_000, // 0.001 SOL
    payTo,
    facilitatorUrl: process.env.FACILITATOR_URL ?? PQ402_API_BASE,
    description: "Express example report",
  },
);

// GET returns the price. POST carries the payment.
app.get("/report", report);
app.post("/report", report);

const port = Number(process.env.PORT ?? 3001);
app.listen(port, () => console.log(`http://localhost:${port}/report`));
