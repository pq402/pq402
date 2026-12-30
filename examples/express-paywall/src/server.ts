import express from "express";
import { PQ402_API_BASE } from "@pq402xyz/sdk";
import { paywall } from "@pq402xyz/sdk/express";

const payTo = process.env.PQ402_PAY_TO;
if (!payTo) throw new Error("Set PQ402_PAY_TO to the Solana address that should be paid");

// PQ402_LOCAL_SIM=1 takes simulated money from `npx @pq402xyz/sdk dev` on this computer. Use it only in development.
const local = process.env.PQ402_LOCAL_SIM === "1";
if (local && process.env.NODE_ENV === "production") throw new Error("PQ402_LOCAL_SIM takes simulated money. Unset it in production");
if (local) console.warn("PQ402_LOCAL_SIM=1: this route takes simulated money, which has no value. Use it only in development.");

const app = express();

// GET returns the price. POST carries the payment, which is too large for a header.
// Not app.use, which would also charge for paths below /report that don't exist.
app.all(
  "/report",
  paywall({
    priceLamports: 1_000_000, // 0.001 SOL
    payTo,
    networks: [local ? "local-sim" : "solana-edgenet-pq"],
    facilitatorUrl: process.env.FACILITATOR_URL ?? (local ? "http://localhost:4020/api/v1" : PQ402_API_BASE),
    description: "Express example report",
  }),
);

// Runs only after the payment has settled.
app.all("/report", (_req, res) => {
  res.json({ report: "Paid content from Express", transaction: res.locals.payment.settle.transaction });
});

const port = Number(process.env.PORT ?? 3001);
app.listen(port, () => console.log(`http://localhost:${port}/report`));
