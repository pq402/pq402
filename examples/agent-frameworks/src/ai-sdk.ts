// An agent of the Vercel AI SDK that can pay. Without MODEL, a scripted stand-in plays the model, so no key is needed.
import { createPayTools } from "@pq402xyz/adapters/ai-sdk";
import { generateText, isStepCount } from "ai";
import { options, prompt } from "./options.js";
import { scriptedAiSdk } from "./scripted.js";

const pay = createPayTools(options);

const { text } = await generateText({
  model: process.env.MODEL ?? scriptedAiSdk(),
  tools: { ...pay.tools },
  stopWhen: isStepCount(5),
  prompt,
});

console.log(text);
console.log(pay.budget());
