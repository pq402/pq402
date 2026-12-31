// Claude with the Anthropic SDK's tool runner, and a way to pay. Without MODEL, a scripted stand-in answers instead of
// the API, so no key is needed.
import Anthropic from "@anthropic-ai/sdk";
import { createPayTools } from "@pq402xyz/adapters/anthropic";
import { options, prompt } from "./options.js";
import { scriptedAnthropic } from "./scripted.js";

const pay = createPayTools(options);

const client = new Anthropic(process.env.MODEL ? {} : scriptedAnthropic());
const message = await client.beta.messages.toolRunner({
  model: process.env.MODEL ?? "claude-opus-5-6",
  max_tokens: 16_000,
  max_iterations: 5,
  tools: [...pay.tools],
  messages: [{ role: "user", content: prompt }],
});

if (message.stop_reason === "refusal") console.log("Claude declined to answer.");
for (const block of message.content) if (block.type === "text") console.log(block.text);
console.log(pay.budget());
