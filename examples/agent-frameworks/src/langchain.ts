// A LangChain.js agent that can pay. Without MODEL, a scripted stand-in plays the model, so no key is needed.
import { createPayTools } from "@pq402xyz/adapters/langchain";
import { createAgent } from "langchain";
import { options, prompt } from "./options.js";
import { scriptedLangchain } from "./scripted.js";

const pay = createPayTools(options);

const agent = createAgent({ model: process.env.MODEL ?? scriptedLangchain(), tools: [...pay.tools] });
const { messages } = await agent.invoke({ messages: [{ role: "user", content: prompt }] });

console.log(messages.at(-1)?.text);
console.log(pay.budget());
