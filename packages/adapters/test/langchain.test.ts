import { AIMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";
import { fakeModel } from "@langchain/core/testing";
import { createSpendingPolicy } from "@pq402xyz/sdk/agents";
import { createAgent } from "langchain";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createPayTools } from "../src/langchain.js";
import type { PayToolOptions, PayToolOutput } from "../src/payer.js";
import { address, PRICE, startWorld, type World } from "./world.js";

let world: World;
let shop: string;
beforeAll(async () => {
  world = await startWorld();
  shop = await world.seller(address(7));
});
afterAll(() => world.close());

/** Runs `createAgent` with a scripted model that requests these paths, one after the other. */
async function buy(over: Partial<PayToolOptions>, paths: string[]): Promise<PayToolOutput[]> {
  const pay = createPayTools({ allowedOrigins: [shop], maxPerCall: PRICE, budget: 100n * PRICE, api: world.api, ...over });
  const model = fakeModel();
  for (const path of paths) model.respondWithTools([{ name: "pay_and_fetch", id: path, args: { url: `${shop}${path}`, method: "GET" } }]);
  model.respond(new AIMessage("Done."));
  const { messages } = await createAgent({ model, tools: pay.tools }).invoke({ messages: [new HumanMessage("Buy the reports.")] });
  return messages.filter((message) => ToolMessage.isInstance(message)).map((message) => JSON.parse(message.content as string) as PayToolOutput);
}

it("applies a daily limit and a freeze that only the developer's code can end", async () => {
  const policy = createSpendingPolicy({ test: { perDay: { lamports: 2n * PRICE } }, freezeAfter: 2 });
  const before = await world.settled();
  const outputs = await buy({ policy }, ["/1", "/2", "/3", "/4", "/5"]);
  expect(outputs.map(({ outcome, code }) => [outcome, code])).toEqual([
    ["paid", null],
    ["paid", null],
    ["refused", "over_day_limit"],
    ["refused", "over_day_limit"],
    ["refused", "policy_frozen"],
  ]);
  expect((await world.settled()) - before).toBe(2);
  expect((await policy.status()).state).toBe("frozen");
});

it("pays nothing after a stop", async () => {
  const policy = createSpendingPolicy({ test: { perDay: { lamports: 9n * PRICE } } });
  await policy.stop();
  const before = await world.settled();
  expect(await buy({ policy }, ["/6"])).toMatchObject([{ outcome: "refused", code: "policy_stopped", payment: null }]);
  expect(await world.settled()).toBe(before);
});

it("refuses standardExact, whose payments approve can't see", () => {
  const mainnet = { standardExact: true, approve: () => true, rpc: {}, maxPerCall: {}, budget: {} };
  expect(() => createPayTools({ allowedOrigins: [shop], maxPerCall: PRICE, budget: PRICE, mainnet: mainnet as never })).toThrow("standardExact isn't supported");
});
