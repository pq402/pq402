import Anthropic from "@anthropic-ai/sdk";
import { AIMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";
import { fakeModel } from "@langchain/core/testing";
import { generateText, isStepCount } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { createAgent } from "langchain";
import * as aiSdk from "../src/ai-sdk.js";
import * as anthropic from "../src/anthropic.js";
import * as langchain from "../src/langchain.js";
import type { PayControls, PayToolOptions, PayToolOutput } from "../src/payer.js";

export interface ToolCall {
  id: string;
  args: Record<string, unknown>;
}

export interface Session extends PayControls {
  /** Runs the framework's own agent loop with a model that makes these calls, one list for each turn. Returns what the model was given. */
  run(turns: ToolCall[][]): Promise<PayToolOutput[]>;
  /** Everything that the model was sent, as text. */
  seen(): string;
}

const name = "pay_and_fetch";

/** LangChain.js checks the arguments against the schema first, and answers with a text of its own. */
const read = (text: string): PayToolOutput => (text.startsWith("{") ? (JSON.parse(text) as PayToolOutput) : ({ outcome: "refused", code: "invalid_arguments", message: text, payment: null } as PayToolOutput));

function openAiSdk(options: PayToolOptions): Session {
  const { tools, ...pay } = aiSdk.createPayTools(options);
  const seen: unknown[] = [];
  const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } };
  return {
    ...pay,
    seen: () => JSON.stringify(seen),
    async run(turns) {
      let turn = 0;
      const model = new MockLanguageModelV4({
        doGenerate: async ({ prompt, tools: given }) => {
          seen.push(prompt, given);
          const calls = turns[turn++];
          return calls
            ? { content: calls.map(({ id, args }) => ({ type: "tool-call" as const, toolCallId: id, toolName: name, input: JSON.stringify(args) })), finishReason: { unified: "tool-calls" as const, raw: undefined }, usage, warnings: [] }
            : { content: [{ type: "text" as const, text: "Done." }], finishReason: { unified: "stop" as const, raw: undefined }, usage, warnings: [] };
        },
      });
      const { steps } = await generateText({ model, tools, prompt: "Buy the report.", stopWhen: isStepCount(turns.length + 1) });
      return steps.flatMap((step) => step.toolResults.map((result) => result.output as PayToolOutput));
    },
  };
}

function openLangchain(options: PayToolOptions): Session {
  const { tools, ...pay } = langchain.createPayTools(options);
  const seen: unknown[] = [];
  return {
    ...pay,
    seen: () => JSON.stringify([seen, tools.map((tool) => [tool.name, tool.description, tool.schema])]),
    async run(turns) {
      const model = fakeModel();
      for (const calls of turns) model.respondWithTools(calls.map(({ id, args }) => ({ name, args, id })));
      model.respond(new AIMessage("Done."));
      const { messages } = await createAgent({ model, tools }).invoke({ messages: [new HumanMessage("Buy the report.")] });
      seen.push(model.calls.map((call) => call.messages));
      return messages.filter((message) => ToolMessage.isInstance(message)).map((message) => read(message.content as string));
    },
  };
}

function openAnthropic(options: PayToolOptions): Session {
  const { tools, ...pay } = anthropic.createPayTools(options);
  const requests: string[] = [];
  return {
    ...pay,
    seen: () => requests.join("\n"),
    async run(turns) {
      const outputs: PayToolOutput[] = [];
      let turn = 0;
      const client = new Anthropic({
        apiKey: "not-a-key",
        fetch: async (_url, init) => {
          requests.push(String(init!.body));
          // The last message holds the results of the last turn.
          const { messages } = JSON.parse(String(init!.body)) as { messages: Array<{ content: string | Array<{ type: string; content: string | Array<{ text: string }> }> }> };
          const last = messages.at(-1)!.content;
          for (const block of typeof last === "string" ? [] : last) {
            if (block.type === "tool_result") outputs.push(read(typeof block.content === "string" ? block.content : block.content[0]!.text));
          }
          const calls = turns[turn++];
          return Response.json({
            id: `msg_${turn}`, type: "message", role: "assistant", model: "claude-opus-5-6", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
            stop_reason: calls ? "tool_use" : "end_turn",
            content: calls ? calls.map(({ id, args }) => ({ type: "tool_use", id, name, input: args })) : [{ type: "text", text: "Done." }],
          });
        },
      });
      await client.beta.messages.toolRunner({ model: "claude-opus-5-6", max_tokens: 16_000, tools, messages: [{ role: "user", content: "Buy the report." }] });
      return outputs;
    },
  };
}

export const frameworks = [
  ["Vercel AI SDK", openAiSdk],
  ["LangChain.js", openLangchain],
  ["Anthropic SDK", openAnthropic],
] as const;
