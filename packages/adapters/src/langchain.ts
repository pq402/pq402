import { tool, type StructuredTool, type ToolRunnableConfig } from "@langchain/core/tools";
import { createGuardedPayer, type PayControls, type PayToolOptions } from "./payer.js";

export type { MainnetApproval, MainnetPayOptions, PayControls, PayToolOptions, PayToolOutput } from "./payer.js";

/**
 * One tool for `createAgent`, `bindTools` or a LangGraph `ToolNode`: `tools: [...pay.tools]`. All calls of one object
 * share its budget, which a restart or a new object resets. The model gets a `PayToolOutput` as JSON.
 *
 * Make one object for each user or session, or set `scope`. If users share one without it, a user can get an answer that
 * another one paid for.
 */
export function createPayTools(options: PayToolOptions): PayControls & { tools: StructuredTool[] } {
  const { name, description, schema, execute, ...controls } = createGuardedPayer(options);
  const pay = tool(
    async (input: unknown, config: ToolRunnableConfig) => JSON.stringify(await execute(input, { id: config.toolCall?.id, signal: config.signal })),
    { name, description, schema },
  );
  return { tools: [pay], ...controls };
}
