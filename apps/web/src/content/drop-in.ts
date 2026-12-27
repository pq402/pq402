/** The tabs on /pay. They need the SDK after 0.8.0. test/drop-in.test.ts compiles and runs them. */
export const dropInNext = `import { withPQ402 } from "@pq402xyz/sdk/next";
const handler = withPQ402({ price: "0.001", asset: "SOL", recipient: "YOUR_SOLANA_ADDRESS" }, () => Response.json({ report: "paid content" }));
export { handler as GET, handler as POST };`;

export const dropInHono = `import { pq402Middleware } from "@pq402xyz/sdk/hono";
app.use("/report", pq402Middleware({ price: "0.001", asset: "SOL", recipient: "YOUR_SOLANA_ADDRESS" }));
app.on(["GET", "POST"], "/report", (c) => c.json({ report: "paid content" }));`;

export const dropInExpress = `import { pq402Middleware } from "@pq402xyz/sdk/express";
app.use("/report", pq402Middleware({ price: "0.001", asset: "SOL", recipient: "YOUR_SOLANA_ADDRESS" }));
app.all("/report", (req, res) => { res.json({ report: "paid content" }); });`;

/** What the Hono and Express lines go into. */
export const honoApp = `import { Hono } from "hono";
const app = new Hono();`;
export const expressApp = `import express from "express";
const app = express();`;
