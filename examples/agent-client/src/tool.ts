// A tool that lets a model pay for URLs, within limits that it can't change. Runs on Solana Edgenet with test SOL.
import { createPq402Tool } from "@pq402xyz/sdk/agents";

const tool = createPq402Tool({
  allowedOrigins: ["https://pq402.com"],
  maxPerCall: 2_000_000n, // 0.002 SOL
  budget: 10_000_000n, // 0.01 SOL in total, until this program ends
  description: "The demo is at https://pq402.com/api/v1/demo/protected.",
});

// Give the model `tool.anthropic`, `tool.openai` (Responses API) or `tool.openaiChat` (Chat Completions).
console.log(JSON.stringify(tool.anthropic, null, 2));

// Then run what it asks for, and send the result back as text. This call stands in for the model's.
const result = await tool.execute({ url: "https://pq402.com/api/v1/demo/protected", method: "GET" });
console.log(JSON.stringify(result, null, 2));
