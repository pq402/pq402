// Stand-ins for a model: each asks for one purchase, then stops. Your own agent doesn't need this file.
import type { ClientOptions } from "@anthropic-ai/sdk";
import { AIMessage } from "@langchain/core/messages";
import { fakeModel } from "@langchain/core/testing";
import { MockLanguageModelV4 } from "ai/test";
import { url } from "./options.js";

const call = { id: "call-1", name: "pay_and_fetch", args: { url, method: "GET" } };
const DONE = "This text is scripted, whatever the tool returned. Set MODEL to use a real model.";

export function scriptedAiSdk() {
  const usage = { inputTokens: { total: 0, noCache: 0, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 0, text: 0, reasoning: undefined } };
  let asked = false;
  return new MockLanguageModelV4({
    doGenerate: async () => {
      if (asked) return { content: [{ type: "text", text: DONE }], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] };
      asked = true;
      return {
        content: [{ type: "tool-call", toolCallId: call.id, toolName: call.name, input: JSON.stringify(call.args) }],
        finishReason: { unified: "tool-calls", raw: undefined },
        usage,
        warnings: [],
      };
    },
  });
}

export const scriptedLangchain = () => fakeModel().respondWithTools([call]).respond(new AIMessage(DONE));

export function scriptedAnthropic(): ClientOptions {
  let turn = 0;
  return {
    apiKey: "not-a-key",
    fetch: async () => {
      turn += 1;
      return Response.json({
        id: `msg_${turn}`,
        type: "message",
        role: "assistant",
        model: "claude-opus-5-6",
        content: turn === 1 ? [{ type: "tool_use", id: call.id, name: call.name, input: call.args }] : [{ type: "text", text: DONE }],
        stop_reason: turn === 1 ? "tool_use" : "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      });
    },
  };
}
