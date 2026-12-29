// A tool that lets a model pay for URLs, within limits that it can't change. Runs on Solana Edgenet with test SOL,
// or in the local simulator if FACILITATOR_URL is http://localhost:4020/api/v1.
import { PQ402_API_BASE } from "@pq402xyz/sdk";
import { createPq402Tool } from "@pq402xyz/sdk/agents";

const demo = `${process.env.FACILITATOR_URL ?? PQ402_API_BASE}/demo/protected`;

const tool = createPq402Tool({
  allowedOrigins: [new URL(demo).origin],
  maxPerCall: 2_000_000n, // 0.002 SOL
  budget: 10_000_000n, // 0.01 SOL in total, until this program ends
  description: `The demo is at ${demo}.`,
});

// Give the model `tool.anthropic`, `tool.openai` (Responses API) or `tool.openaiChat` (Chat Completions).
console.log(JSON.stringify(tool.anthropic, null, 2));

// Then run what it asks for, and send the result back as text. This call stands in for the model's.
const result = await tool.execute({ url: demo, method: "GET" });
console.log(JSON.stringify(result, null, 2));
