import { betaTool } from "@anthropic-ai/sdk/helpers/beta/json-schema";
import type { BetaRunnableTool } from "@anthropic-ai/sdk/lib/tools/BetaRunnableTool";
import { createGuardedPayer, type PayControls, type PayToolOptions } from "./payer.js";

export type { MainnetApproval, MainnetPayOptions, PayControls, PayToolOptions, PayToolOutput } from "./payer.js";

/**
 * One tool for `client.beta.messages.toolRunner`: `tools: [...pay.tools]`. All calls of one object share its budget,
 * which a restart or a new object resets. The model gets a `PayToolOutput` as JSON.
 *
 * Make one object for each user or session, or set `scope`. If users share one without it, a user can get an answer that
 * another one paid for. The runner calls `scope` where you await it, not where you create it, so await it inside the
 * user's context.
 */
export function createPayTools(options: PayToolOptions): PayControls & { tools: BetaRunnableTool[] } {
  const { name, description, schema, execute, ...controls } = createGuardedPayer(options);
  const pay = betaTool({
    name,
    description,
    inputSchema: schema as { type: "object" },
    strict: true,
    run: async (input: unknown, context) => JSON.stringify(await execute(input, { id: context?.toolUse?.id, signal: context?.signal })),
  });
  return { tools: [pay], ...controls };
}
