import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createPq402Fetch, createPq402Tool, Pq402AgentError } from "../src/agents/index.js";
import { startSimulator, type Simulator } from "../src/cli/dev/server.js";
import { agentFromKeypair, createPq402Client, generateMlDsa44Keypair, sendPayment, type PreparedPayment } from "../src/index.js";

/** In Node, the signal of a `new Request(url, { signal })` stops following the caller's once that Request is garbage collected. */
setFlagsFromString("--expose-gc");
const collect = runInNewContext("gc") as () => void;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let simulator: Simulator;
/** Answers with a body that never ends. */
const stalled = createServer((_, response) => void response.writeHead(200, { "content-type": "text/plain" }).write("The first part"));
let stalledUrl: string;
beforeAll(async () => {
  simulator = await startSimulator({ port: 0 });
  await new Promise<void>((resolve) => stalled.listen(0, "127.0.0.1", resolve));
  stalledUrl = `http://127.0.0.1:${(stalled.address() as AddressInfo).port}/`;
});
afterAll(async () => {
  stalled.closeAllConnections();
  stalled.close();
  await simulator.close();
});

it.each(["init", "Request"])("a cancel before the payment leaves stops it after a garbage collection, with the signal in the %s", async (where) => {
  const url = `${simulator.origin}/protected`;
  let sent = 0;
  for (let round = 0; round < 5; round += 1) {
    const abort = new AbortController();
    const pay = createPq402Fetch({
      allowedOrigins: [simulator.origin],
      maxPerCall: 1_000n,
      budget: 1_000_000n,
      fetch: (input, init) => {
        if (init?.body && String(input).endsWith("/protected")) sent += 1;
        return fetch(input, init);
      },
      beforeEdgenetSign: async () => {
        await pause(5);
        collect();
        await pause(5);
        abort.abort();
      },
    });
    const { signal } = abort;
    const error = await (where === "init" ? pay(url, { signal }) : pay(new Request(url, { signal }))).then(() => null, (thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(Pq402AgentError);
    expect((error as Pq402AgentError).paid).toBe("no");
  }
  expect(sent).toBe(0);
}, 30_000);

/** Reads the answer while garbage is collected all the time, and says how the wait ended. Nothing here holds the signal. */
async function wait(ask: (signal: AbortSignal) => Promise<Response>, signal: () => AbortSignal): Promise<string> {
  const collecting = setInterval(collect, 10);
  try {
    const response = await ask(signal());
    return await Promise.race([response.text().then(() => "answered", (error: Error) => error.name), pause(2_000).then(() => "still waiting")]);
  } finally {
    clearInterval(collecting);
  }
}
const cancelled = () => {
  const abort = new AbortController();
  setTimeout(() => abort.abort(), 300);
  return abort.signal;
};

/** Stalls the free answer, or the one to the payment. */
const agent = (stall: "free" | "paid") =>
  createPq402Fetch({
    allowedOrigins: [simulator.origin],
    maxPerCall: 1_000n,
    budget: 1_000n,
    fetch: (input, init) => fetch(stall === "free" || (init?.body && String(input).endsWith("/protected")) ? stalledUrl : input, init),
  });
const client = () => createPq402Client({ keys: { agent: agentFromKeypair(generateMlDsa44Keypair()) } });
const payment = { url: "", payload: {}, terms: {} } as unknown as PreparedPayment;

const waits: Array<[string, (signal: AbortSignal) => Promise<Response>]> = [
  ["createPq402Fetch, free, init", (signal) => agent("free")(`${simulator.origin}/protected`, { signal })],
  ["createPq402Fetch, free, Request", (signal) => agent("free")(new Request(`${simulator.origin}/protected`, { signal }))],
  ["createPq402Fetch, paid, init", (signal) => agent("paid")(`${simulator.origin}/protected`, { signal })],
  ["createPq402Fetch, paid, Request", (signal) => agent("paid")(new Request(`${simulator.origin}/protected`, { signal }))],
  ["createPq402Client, Request", (signal) => client().fetch(new Request(stalledUrl, { signal }))],
  // Without the fix, its timeout is lost only in Node.js 20.
  ["sendPayment", async (signal) => (await sendPayment({ ...payment, url: stalledUrl }, { signal })).response],
];
it.each(waits)("%s: a cancel or a timeout still ends the wait for the rest of an answer", async (_, ask) => {
  expect([await wait(ask, cancelled), await wait(ask, () => AbortSignal.timeout(300))]).toEqual(["AbortError", "TimeoutError"]);
});

it("createPq402Client takes a Request in a browser without AbortSignal.any, and the tool gets an answer", async () => {
  const any = Object.getOwnPropertyDescriptor(AbortSignal, "any")!;
  Reflect.deleteProperty(AbortSignal, "any");
  try {
    expect((await client().fetch(new Request(`${simulator.origin}/api/v1/status`))).status).toBe(200);
    const tool = createPq402Tool({ allowedOrigins: [simulator.origin], maxPerCall: 1_000n, budget: 1_000n });
    const { signal } = new AbortController();
    expect(await tool.execute({ url: `${simulator.origin}/protected`, method: "GET" }, { signal })).toMatchObject({ ok: true, payment: { paid: "yes" } });
  } finally {
    Object.defineProperty(AbortSignal, "any", any);
  }
});
