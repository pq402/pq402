// A seller with two paid reports on this computer. It knows nothing about the agent, its limits or its reviews.
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { PQ402_API_BASE } from "@pq402xyz/sdk";
import { paywall } from "@pq402xyz/sdk/hono";
import { Hono } from "hono";

export const PRICE = 1_000_000; // 0.001 test SOL
export const HIGH_PRICE = 5_000_000; // 0.005 test SOL

export async function startSeller(payTo: string) {
  const app = new Hono();
  let payments = 0;
  // A payment arrives as a POST, whatever becomes of it.
  app.use(async (c, next) => {
    if (c.req.method === "POST") payments += 1;
    await next();
  });
  // PQ402's hosted facilitator signs too, pays the network fee and settles.
  const charge = (priceLamports: number) => paywall({ priceLamports, payTo, networks: ["solana-edgenet-pq"], facilitatorUrl: PQ402_API_BASE });
  app.use("/report", charge(PRICE));
  app.use("/expensive", charge(HIGH_PRICE));
  // Runs only after the payment has settled.
  app.on(["GET", "POST"], ["/report", "/expensive"], (c) => c.json({ report: "Paid content" }));

  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise<void>((ready, failed) => server.once("listening", ready).once("error", failed));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, payments: () => payments, close: () => server.close() };
}
