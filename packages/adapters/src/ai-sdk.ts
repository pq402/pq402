import { jsonSchema, tool, type Tool } from "ai";
import { createGuardedPayer, type PayControls, type PayToolOptions, type PayToolOutput } from "./payer.js";

export type { MainnetApproval, MainnetPayOptions, PayControls, PayToolOptions, PayToolOutput } from "./payer.js";

type PayTool = Tool<{ url: string; method: string }, PayToolOutput>;

/**
 * One tool for `generateText`, `streamText` or an agent of the Vercel AI SDK: `tools: { ...pay.tools }`. All calls of
 * one object share its budget, which a restart or a new object resets.
 *
 * Make one object for each user or session, or set `scope`. If users share one without it, a user can get an answer that
 * another one paid for.
 */
export function createPayTools(options: PayToolOptions): PayControls & { tools: Record<string, PayTool> } {
  const { name, description, schema, execute, ...controls } = createGuardedPayer(options);
  const pay = tool({
    description,
    // `execute` checks the arguments itself.
    inputSchema: jsonSchema<{ url: string; method: string }>(schema),
    strict: true,
    execute: (input, { toolCallId, abortSignal }) => execute(input, { id: toolCallId, signal: abortSignal }),
  });
  return { tools: { [name]: pay }, ...controls };
}
