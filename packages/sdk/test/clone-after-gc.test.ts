import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startSimulator, type Simulator } from "../src/cli/dev/server.js";
import { isUnclear } from "../src/client/unclear.js";
import { preparePayment, sendPayment, withPq402Paywall, type PaywallOptions } from "../src/index.js";
import { withPaywall } from "../src/middleware/next.js";

type WebHandler = Parameters<typeof withPq402Paywall>[0];

/** Node.js 20 cancels a body that wasn't read yet when a clone of it is garbage collected. Every version does so for a collected answer of `fetch`. */
setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;
const collect = async () => {
  for (let round = 0; round < 4; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    gc();
  }
};

let simulator: Simulator;
const upstream = createServer((_, response) => void response.end("from another server"));
let upstreamUrl: string;
beforeAll(async () => {
  simulator = await startSimulator({ port: 0 });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/`;
});
afterAll(async () => {
  upstream.closeAllConnections();
  upstream.close();
  await simulator.close();
});

const wrappers: Array<[string, (handler: WebHandler, options: PaywallOptions) => (request: Request) => Promise<Response>]> = [
  ["withPq402Paywall", withPq402Paywall],
  ["withPaywall for Next.js", (handler, options) => {
    const route = withPaywall(options, handler as never);
    return (request) => route(request, { params: Promise.resolve({}) });
  }],
];

/** Pays once at a paywall whose facilitator is the simulator. Garbage is collected while it settles, and before the answer is read. */
async function buy(wrap: (typeof wrappers)[number][1], handler: WebHandler): Promise<{ status: number; body: string; receiptProblem: string | null }> {
  const api = `${simulator.origin}/api/v1`;
  const { payTo } = (await (await fetch(`${api}/status`)).json()) as { payTo: string };
  const route = wrap(handler, {
    networks: ["local-sim"], facilitatorUrl: api, payTo, priceLamports: 1_000,
    fetch: async (input, init) => {
      const answer = await fetch(input, init);
      await collect();
      return answer;
    },
  });
  const url = `${simulator.origin}/report`;
  const payment = await preparePayment(url, await route(new Request(url)), { api, maxLamports: 1_000n });
  const { response, receiptProblem } = await sendPayment(payment, { fetch: async (input, init) => route(new Request(input, { ...init, signal: null })) });
  await collect();
  return { status: response.status, body: await response.text(), receiptProblem };
}

it.each(wrappers)("%s: the handler can read the body that carried the payment", async (_, wrap) => {
  const paid = await buy(wrap, async (request) => Response.json(Object.keys((await request.json()) as object)));
  expect(paid).toEqual({ status: 200, body: expect.stringContaining('"paymentPayload"') as string, receiptProblem: null });
});

it.each(wrappers)("%s: the handler can pass on the stream of that body", async (_, wrap) => {
  const paid = await buy(wrap, async (request) => {
    const { body } = request;
    await collect();
    return new Response(body);
  });
  expect(paid).toEqual({ status: 200, body: expect.stringContaining('"paymentPayload"') as string, receiptProblem: null });
});

it.each(wrappers)("%s: a handler doesn't have to read the body", async (_, wrap) => {
  expect(await buy(wrap, () => new Response("report"))).toEqual({ status: 200, body: "report", receiptProblem: null });
});

it.each(wrappers)("%s: the handler can return what another server answered", async (_, wrap) => {
  expect(await buy(wrap, () => fetch(upstreamUrl))).toEqual({ status: 200, body: "from another server", receiptProblem: null });
});

it("a refusal can still be read after the check whether it is unclear", async () => {
  const refusal = Response.json({ error: "checkout_expired", charged: false }, { status: 410 });
  expect(await isUnclear(refusal, true)).toBe(false);
  await collect();
  expect(await refusal.json()).toEqual({ error: "checkout_expired", charged: false });
});
