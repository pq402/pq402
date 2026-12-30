import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentFromKeypair, base58Encode, base64ToBytes, bridgeFetch, bytesToBase64, computeTransactionId, createFacilitator, createPaymentPayload, createPaywall, decodeHeaderJson, deriveMlDsa44Keypair, deriveMlDsa65Keypair,
  HEADER_PAYMENT_REQUIRED, HEADER_PAYMENT_SIGNATURE, HEADER_PQ402_TRANSACTION, mainnetWalletFromSecretKey, NETWORK_EDGENET_PQ, NETWORK_MAINNET_BRIDGE, RedisRestPaymentStore,
  type FacilitatorRequest, type PaymentRequired,
} from "../src/index.js";
import { pq402Middleware as expressMiddleware } from "../src/middleware/express.js";
import { pq402Middleware as honoMiddleware } from "../src/middleware/hono.js";
import { withPQ402 } from "../src/middleware/next.js";
import { FakeMainnet } from "./fake-mainnet.js";
import { FakeRpc } from "./fake-rpc.js";

const example = (name: string) => createRequire(new URL(`../../../examples/${name}/package.json`, import.meta.url));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const express = example("express-paywall")("express") as any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { Hono } = (await import(pathToFileURL(example("hono-paywall").resolve("hono")).href)) as any;

const fill = (n: number) => new Uint8Array(32).fill(n);
const keypair = deriveMlDsa44Keypair(fill(11));
const receiptKey = deriveMlDsa65Keypair(fill(12));
const agent = agentFromKeypair(deriveMlDsa44Keypair(fill(21)));
const seller = mainnetWalletFromSecretKey(fill(32)).address;
const LIMIT = 90_000;
const REDIS_LIMIT = 10_000;

/** A real server that takes the request and then says nothing, or starts an answer that never ends. */
type Stall = "silent" | "endless";
const stalls: Stall[] = ["silent", "endless"];
function stall(how: Stall, res: ServerResponse): void {
  if (how === "endless") res.writeHead(200, { "content-type": "application/json" }).write('{"success":');
}

const servers: Array<ReturnType<typeof createServer>> = [];
async function listen(answer: (path: string, body: string, res: ServerResponse) => void): Promise<string> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => answer(req.url!, Buffer.concat(chunks).toString(), res));
  }).listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const realFetch = globalThis.fetch;
const realTimeout = globalThis.setTimeout;
const pause = (ms: number) => new Promise((resolve) => realTimeout(resolve, ms));
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 300 && !done(); i += 1) await pause(10);
  expect(done()).toBe(true);
}

/** The sockets are real and the clock isn't: still open 1 ms before the limit, over at the limit. */
async function endsAt<T>(limit: number, work: Promise<T>, reached: () => boolean): Promise<T> {
  let over = false;
  const end = () => (over = true);
  work.then(end, end);
  await until(reached);
  // So that the start of an endless answer arrives.
  await pause(50);
  vi.advanceTimersByTime(limit - 1);
  await pause(20);
  expect(over).toBe(false);
  vi.advanceTimersByTime(1);
  await until(() => over);
  return work;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  // Node.js runs these on a clock of its own.
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), ms);
    return controller.signal;
  });
  // The paywall asks Edgenet itself for a blockhash.
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => (String(input).startsWith("http://127.0.0.1:") ? realFetch(input, init) : Promise.reject(new Error("no network in tests"))));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  ran.mockReset();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

/** The paid handler. */
const ran = vi.fn();
type Send = (init?: RequestInit) => Promise<Response>;
const options = (facilitatorUrl: string) => ({ price: "0.001", asset: "SOL", recipient: seller, facilitatorUrl }) as const;
const paywalls: Record<string, (url: string) => Promise<Send>> = {
  async createPaywall(facilitatorUrl) {
    const paywall = createPaywall({ priceLamports: 1_000_000n, payTo: seller, facilitatorUrl, rpc: new FakeRpc() });
    return (init) => paywall(new Request("https://shop.test/a", init), () => (ran(), new Response("sold")));
  },
  async withPQ402(url) {
    const route = withPQ402(options(url), () => (ran(), new Response("sold")));
    return (init) => route(new Request("https://shop.test/a", init), { params: Promise.resolve({}) });
  },
  async "Hono's pq402Middleware"(url) {
    const app = new Hono();
    app.use(honoMiddleware(options(url)));
    app.all("*", (c: { text(value: string): Response }) => (ran(), c.text("sold")));
    return async (init) => app.fetch(new Request("https://shop.test/a", init));
  },
  async "Express's pq402Middleware"(url) {
    const app = express();
    app.use(expressMiddleware(options(url)));
    app.use((_req: unknown, res: { send(value: string): void }) => (ran(), res.send("sold")));
    const server = app.listen(0, "127.0.0.1");
    servers.push(server);
    await once(server, "listening");
    return (init) => realFetch(`http://127.0.0.1:${server.address().port}/a`, init);
  },
};

/** A facilitator that accepts every payment, until `stuck` names the path that stalls. */
async function facilitator(how: Stall = "silent") {
  const state = { stuck: "", stalled: 0, settles: 0, answers: {} as Record<string, string> };
  const address = agentFromKeypair(keypair);
  const answers: Record<string, unknown> = {
    "/status": {
      modes: [NETWORK_EDGENET_PQ, NETWORK_MAINNET_BRIDGE],
      receiptPublicKey: bytesToBase64(receiptKey.publicKey),
      facilitator: { address: base58Encode(address.address), publicKey: bytesToBase64(address.publicKey), bump: address.bump },
    },
    "/verify": { isValid: true },
  };
  const url = await listen((path, _body, res) => {
    if (path === "/settle") state.settles += 1;
    if (path === state.stuck) {
      state.stalled += 1;
      return stall(how, res);
    }
    res.setHeader("content-type", "application/json");
    res.end(state.answers[path] ?? JSON.stringify(answers[path]));
  });
  return { url, state };
}

const post = (paymentPayload: unknown): RequestInit => ({
  method: "POST",
  headers: { [HEADER_PAYMENT_SIGNATURE]: "body", "content-type": "application/json" },
  body: JSON.stringify({ paymentPayload }),
});

async function edgenetPayment(send: Send) {
  const required = decodeHeaderJson<PaymentRequired>((await send()).headers.get(HEADER_PAYMENT_REQUIRED)!);
  required.accepts[0]!.extra!.recentBlockhash ??= base58Encode(fill(5));
  const paymentPayload = await createPaymentPayload({ required, requirements: required.accepts[0]!, keys: { agent } });
  const id = computeTransactionId(base64ToBytes((paymentPayload.payload as { transaction: string }).transaction));
  return { required, paymentPayload, id };
}

describe("a facilitator that stops answering", () => {
  describe.each(Object.keys(paywalls))("%s", (name) => {
    it.each(stalls)("calls a payment unknown if /settle is %s", async (how) => {
      const { url, state } = await facilitator(how);
      const send = await paywalls[name]!(url);
      const { paymentPayload, id } = await edgenetPayment(send);
      state.stuck = "/settle";
      const response = await endsAt(LIMIT, send(post(paymentPayload)), () => state.stalled === 1);
      // Not a 402, which would ask for another payment.
      expect(response.status).toBe(502);
      expect(response.headers.get(HEADER_PAYMENT_REQUIRED)).toBeNull();
      expect(response.headers.get(HEADER_PQ402_TRANSACTION)).toBe(id);
      expect(await response.json()).toEqual({ error: "facilitator_unreachable", message: expect.stringContaining("Don't pay again") });
      expect(state.settles).toBe(1);
      expect(ran).not.toHaveBeenCalled();
    });

    it.each(stalls)("settles nothing if /verify is %s", async (how) => {
      const { url, state } = await facilitator(how);
      const send = await paywalls[name]!(url);
      const { paymentPayload } = await edgenetPayment(send);
      state.stuck = "/verify";
      const status = send(post(paymentPayload)).then((response) => response.status, () => "threw");
      expect(await endsAt(LIMIT, status, () => state.stalled === 1)).toBe(name === "createPaywall" ? "threw" : 502);
      expect(state.settles).toBe(0);
      expect(ran).not.toHaveBeenCalled();
    });
  });

  const bridge = (facilitatorUrl: string): Send => {
    const paywall = createPaywall({ priceLamports: 1_000_000n, payTo: seller, facilitatorUrl, networks: [NETWORK_MAINNET_BRIDGE] });
    return (init) => paywall(new Request("https://shop.test/a", init), () => (ran(), new Response("sold")));
  };

  it.each(stalls.flatMap((how) => [["/verify", how], ["/settle", how]] as const))("names the Mainnet transaction if %s is %s", async (path, how) => {
    const { url, state } = await facilitator(how);
    const send = bridge(url);
    const { accepts } = decodeHeaderJson<PaymentRequired>((await send()).headers.get(HEADER_PAYMENT_REQUIRED)!);
    const transaction = base58Encode(new Uint8Array(64).fill(7));
    state.stuck = path;
    const response = await endsAt(LIMIT, send(post({ x402Version: 2, accepted: accepts[0], payload: { mode: NETWORK_MAINNET_BRIDGE, transaction } })), () => state.stalled === 1);
    expect(response.status).toBe(502);
    expect(response.headers.get(HEADER_PQ402_TRANSACTION)).toBe(transaction);
    expect(ran).not.toHaveBeenCalled();
  });

  it.each(stalls)("asks for no real money if /status is %s", async (how) => {
    const { url, state } = await facilitator(how);
    state.stuck = "/status";
    const response = await endsAt(LIMIT, bridge(url)(), () => state.stalled === 1);
    expect([response.status, await response.json()]).toEqual([503, { error: "mainnet_unavailable" }]);
  });

  it.each(stalls)("asks for no test money if /status is %s", async (how) => {
    const { url, state } = await facilitator(how);
    state.stuck = "/status";
    const response = await endsAt(LIMIT, (await paywalls.withPQ402!(url))(), () => state.stalled === 1);
    expect([response.status, await response.json()]).toMatchObject([502, { error: "facilitator_unreachable" }]);
  });
});

const garbled = ['{"error":"bad gateway"}', "{}", "[]", '"ok"', "true", "false", "null", "", "<html>"];
describe.each(["createPaywall", "withPQ402"])("%s and a facilitator that answers strangely", (name) => {
  const lookalikes = ["false", '"true"', '"false"', "1", "null"].map((success) => `{"success":${success}}`);
  const badReasons = ['""', "5", "{}"].map((reason) => `{"success":false,"errorReason":${reason}}`);

  it.each([...garbled, ...lookalikes, ...badReasons])("calls a payment unknown if /settle says %s", async (text) => {
    const { url, state } = await facilitator();
    const send = await paywalls[name]!(url);
    const { paymentPayload, id } = await edgenetPayment(send);
    state.answers["/settle"] = text;
    const response = await send(post(paymentPayload));
    expect([response.status, response.headers.get(HEADER_PQ402_TRANSACTION)]).toEqual([502, id]);
    expect(await response.json()).toEqual({ error: "facilitator_unreachable", message: expect.stringContaining("Don't pay again") });
    expect(ran).not.toHaveBeenCalled();
  });

  it.each([undefined, "", "a\nb", 5, "ab".repeat(32)])("names the buyer's transaction in a refusal that names %j", async (transaction) => {
    const { url, state } = await facilitator();
    const send = await paywalls[name]!(url);
    const { paymentPayload, id } = await edgenetPayment(send);
    state.answers["/settle"] = JSON.stringify({ success: false, errorReason: "settlement_failed", transaction });
    const response = await send(post(paymentPayload));
    expect([response.status, response.headers.get(HEADER_PQ402_TRANSACTION)]).toEqual([402, id]);
    expect(await response.json()).toMatchObject({ error: "settlement_failed" });
    expect(ran).not.toHaveBeenCalled();
  });

  it.each([...garbled, '{"isValid":"true"}', '{"isValid":"false"}', '{"isValid":1}', '{"success":true}'])("settles nothing if /verify says %s", async (text) => {
    const { url, state } = await facilitator();
    const send = await paywalls[name]!(url);
    const { paymentPayload } = await edgenetPayment(send);
    state.answers["/verify"] = text;
    const answer = await send(post(paymentPayload)).then(async (response) => [response.status, ((await response.json()) as { error: string }).error], () => "threw");
    const unreadable = name === "createPaywall" ? "threw" : [502, "facilitator_unreachable"];
    expect(answer).toEqual(["", "<html>"].includes(text) ? unreadable : [402, "payment verification failed"]);
    expect(state.settles).toBe(0);
    expect(ran).not.toHaveBeenCalled();
  });
});

// In Bridge Mode the transfer is final before the seller asks the facilitator about it.
describe.each(["createPaywall", "withPQ402"])("%s on Mainnet, with the SDK's own buyer", (name) => {
  async function buy(verify: string) {
    vi.useRealTimers();
    const { url, state } = await facilitator();
    state.answers["/verify"] = verify;
    const sold = () => (ran(), new Response("sold"));
    const plain = createPaywall({ priceLamports: 1_000_000n, payTo: seller, facilitatorUrl: url, networks: [NETWORK_MAINNET_BRIDGE] });
    const route = withPQ402({ ...options(url), network: NETWORK_MAINNET_BRIDGE }, sold);
    const chain = new FakeMainnet();
    const buyer = mainnetWalletFromSecretKey(fill(31));
    for (const address of [buyer.address, seller]) chain.sol.set(address, 1_000_000_000n);
    const shop = (async (input: string, init?: RequestInit) => {
      if (new URL(input).origin !== "https://shop.test") return realFetch(input, init);
      const request = new Request(input, init);
      return name === "createPaywall" ? plain(request, sold) : route(request, { params: Promise.resolve({}) });
    }) as typeof fetch;
    const { response, payment } = await bridgeFetch("https://shop.test/a", undefined, {
      wallet: buyer, authorizationKey: deriveMlDsa65Keypair(fill(41)), rpc: chain.rpc(), maxLamports: 1_000_000n, api: url, fetch: shop,
    });
    expect([...chain.landed.keys()]).toEqual([payment!.transaction]);
    expect(response.headers.get(HEADER_PQ402_TRANSACTION)).toBe(payment!.transaction);
    expect(state.settles).toBe(0);
    expect(ran).not.toHaveBeenCalled();
    return response;
  }

  it.each([
    ...garbled, '{"isValid":"true"}', '{"isValid":"false","invalidReason":"x"}', '{"isValid":1}', '{"invalidReason":"x"}',
    '{"isValid":false}', '{"isValid":false,"invalidReason":""}', '{"isValid":false,"invalidReason":5}',
  ])("asks for no second payment if /verify says %s", async (text) => {
    const response = await buy(text);
    expect(response.status).toBe(502);
    expect(response.headers.get(HEADER_PAYMENT_REQUIRED)).toBeNull();
    expect(await response.json()).toEqual({ error: "facilitator_unreachable", message: expect.stringContaining("Don't pay again") });
  });

  it.each(["transaction_too_old", "mainnet_unavailable"])("names the transaction in a refusal with %s", async (invalidReason) => {
    const response = await buy(JSON.stringify({ isValid: false, invalidReason }));
    expect([response.status, await response.json()]).toMatchObject([402, { error: invalidReason }]);
  });
});

// Without an ID in the payment, only the facilitator can name one.
it.each([["ab".repeat(32), "ab".repeat(32)], ["a\nb", null]])("passes on %j only if it is a transaction ID", async (transaction, named) => {
  const { url, state } = await facilitator();
  const send = await paywalls.createPaywall!(url);
  const { paymentPayload } = await edgenetPayment(send);
  (paymentPayload.payload as { transaction: string }).transaction = "gg--";
  state.answers["/settle"] = JSON.stringify({ success: false, errorReason: "settlement_failed", transaction });
  const response = await send(post(paymentPayload));
  expect([response.status, response.headers.get(HEADER_PQ402_TRANSACTION)]).toEqual([402, named]);
});

it("still answers a buyer who has paid if the facilitator names the transaction in a form that no header can hold", async () => {
  const { url, state } = await facilitator();
  const send = await paywalls.createPaywall!(url);
  const { paymentPayload, id } = await edgenetPayment(send);
  state.answers["/settle"] = JSON.stringify({ success: true, transaction: "a\nb" });
  const response = await send(post(paymentPayload));
  expect([response.status, response.headers.get(HEADER_PQ402_TRANSACTION)]).toEqual([200, id]);
});

it("still answers if the payment holds no ID and the facilitator names one that no header can hold", async () => {
  const { url, state } = await facilitator();
  const send = await paywalls.createPaywall!(url);
  const { paymentPayload } = await edgenetPayment(send);
  (paymentPayload.payload as { transaction: string }).transaction = "gg--";
  state.answers["/settle"] = JSON.stringify({ success: true, transaction: "a\nb" });
  const response = await send(post(paymentPayload));
  expect([response.status, response.headers.get(HEADER_PQ402_TRANSACTION)]).toEqual([200, null]);
  expect(ran).toHaveBeenCalledTimes(1);
});

it.each([undefined, "", "ok", "QUEUED", 0, 1, true, {}])("fails a claim if Redis answers %j", async (result) => {
  const store = new RedisRestPaymentStore({ url: "https://redis.test", token: "t", fetch: async () => Response.json({ result }) });
  await expect(store.claim("id", 60)).rejects.toThrow("unexpected answer");
});

it("calls a payment unknown if a facilitator in this process throws, and keeps the cause to itself", async () => {
  const own = createFacilitator({ keys: { mldsa44: { ...agentFromKeypair(keypair), keypair }, mldsa65: receiptKey, ephemeral: false }, rpc: new FakeRpc(), autoAirdrop: false });
  vi.spyOn(own, "settle").mockRejectedValue(new Error("https://rpc.internal/?key=secret"));
  const paywall = createPaywall({ priceLamports: 1_000_000n, payTo: seller, facilitator: own });
  const send: Send = (init) => paywall(new Request("https://shop.test/a", init), () => (ran(), new Response("sold")));
  const { paymentPayload, id } = await edgenetPayment(send);
  const response = await send(post(paymentPayload));
  expect([response.status, response.headers.get(HEADER_PQ402_TRANSACTION)]).toEqual([502, id]);
  const text = await response.text();
  expect(text).toContain("facilitator_unreachable");
  expect(text).not.toContain("secret");
  expect(ran).not.toHaveBeenCalled();
});

describe.each(stalls)("a Redis server that is %s", (how) => {
  it.each<[string, (store: RedisRestPaymentStore) => Promise<unknown>]>([
    ["claim", (store) => store.claim("id", 60)],
    ["release", (store) => store.release("id")],
    ["claimHolder", (store) => store.claimHolder("id")],
    ["readRecord", (store) => store.readRecord("id")],
    ["replaceRecord", (store) => store.replaceRecord("id", null, "{}", 60)],
  ])("fails %s", async (_name, command) => {
    let commands = 0;
    const url = await listen((_path, _body, res) => {
      commands += 1;
      stall(how, res);
    });
    const failed = command(new RedisRestPaymentStore({ url, token: "t" })).then(() => "done", () => "failed");
    expect(await endsAt(REDIS_LIMIT, failed, () => commands === 1)).toBe("failed");
  });

  it("stops a payment before it is sent, and never frees its claim", async () => {
    const commands: string[] = [];
    let stuck = true;
    // It carries the first claim out, and only the answer is lost.
    const url = await listen((_path, body, res) => {
      commands.push((JSON.parse(body) as string[])[0]!);
      if (stuck) return stall(how, res);
      res.end(JSON.stringify({ result: null }));
    });
    const rpc = new FakeRpc();
    const own = createFacilitator({
      keys: { mldsa44: { ...agentFromKeypair(keypair), keypair }, mldsa65: receiptKey, ephemeral: false },
      rpc, store: new RedisRestPaymentStore({ url, token: "t" }), autoAirdrop: false,
    });
    const paywall = createPaywall({ priceLamports: 1_000_000n, payTo: seller, facilitator: own });
    const { required, paymentPayload, id } = await edgenetPayment((init) => paywall(new Request("https://shop.test/a", init), () => new Response("sold")));
    const request: FacilitatorRequest = { x402Version: 2, paymentPayload, paymentRequirements: required.accepts[0]! };
    const work = own.settle(request);
    await until(() => commands.length === 1);
    vi.advanceTimersByTime(REDIS_LIMIT);
    // Then it asks once whose claim it is, for 3 seconds.
    const first = await endsAt(3_000, work, () => commands.length === 2);
    expect(first).toMatchObject({ success: false, errorReason: "payment_store_unavailable", transaction: id });
    stuck = false;
    expect(await own.settle(request)).toMatchObject({ success: false, errorReason: "transaction_replayed" });
    expect(commands).toEqual(["SET", "EVAL", "SET", "EVAL"]);
    expect(rpc.sent).toHaveLength(0);
  });
});
