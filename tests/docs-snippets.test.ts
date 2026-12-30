import { once } from "node:events";
import { createServer, type RequestListener, type Server } from "node:http";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import ts from "typescript";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as sdk from "@pq402xyz/sdk";
import * as agents from "@pq402xyz/sdk/agents";
import * as expressAdapter from "@pq402xyz/sdk/express";
import * as honoAdapter from "@pq402xyz/sdk/hono";
import * as nextAdapter from "@pq402xyz/sdk/next";
import * as reactEntry from "@pq402xyz/sdk/react";
import * as x402 from "@pq402xyz/sdk/x402";
import { paywallByHand, paywallCors, paywallFastify, paywallNode, paywallStandard, paywallTerms } from "../apps/web/src/content/docs/samples/accept.js";
import { receiptCheck, receiptSale } from "../apps/web/src/content/docs/samples/agents.js";
import * as samples from "../apps/web/src/content/docs/samples/agents.js";
import { exactFacilitator, exactFacilitatorClient, exactFacilitatorServer } from "../apps/web/src/content/docs/samples/reference.js";
import * as snippets from "../apps/web/src/content/snippets.js";
import { fakeEdgenet, fill, wallet } from "./support.js";
import { SharedStore } from "./support/shared-store.js";
import { startSvmChain } from "./support/svm-chain.js";

/** Webhooks of PQ402 Pay leave through node:https. They go to the snippet's own server here. */
const hook = vi.hoisted(() => ({ deliver: async (_url: string, _init: { method: string; headers: Record<string, string>; body: string }): Promise<number> => 500 }));
vi.mock("node:dns/promises", () => ({ lookup: async () => [{ address: "93.184.215.14", family: 4 }] }));
vi.mock("node:https", () => ({
  request: (options: { hostname?: string; host?: string; servername?: string; path: string; headers: Record<string, string> }, answer: (response: unknown) => void) => ({
    on: () => undefined,
    destroy: () => undefined,
    end: (body: string) => void hook.deliver(`https://${options.headers.host ?? options.headers.Host ?? options.servername}${options.path}`, { method: "POST", headers: options.headers, body })
      .then((statusCode) => answer({ statusCode, on: (event: string, listener: () => void) => { if (event === "end") listener(); } })),
  }),
}));

/** The route file for a path, and what its folder names in brackets stand for. */
function route(path: string): { file: string; params: Record<string, string> } {
  const params: Record<string, string> = {};
  let dir = api;
  for (const part of path.split("/").filter(Boolean)) {
    const dynamic = readdirSync(dir).find((name) => name.startsWith("["));
    if (existsSync(resolve(dir, part))) dir = resolve(dir, part);
    else if (dynamic) { params[dynamic.slice(1, -1)] = part; dir = resolve(dir, dynamic); } else throw new Error(`No route for ${path}`);
  }
  return { file: resolve(dir, "route.ts"), params };
}

/** Runs the code that people copy from /docs, against the real API routes with a stand-in for Edgenet. */
const root = resolve(import.meta.dirname, "..");
const api = resolve(root, "apps/web/src/app/api/v1");
const from = (example: string) => createRequire(resolve(root, `examples/${example}/package.json`));
const realFetch = globalThis.fetch;
const seller = sdk.base58Encode(wallet(5).address);
const receiptKey = sdk.deriveMlDsa65Keypair(fill(3));

const modules: Record<string, () => unknown> = {
  "@pq402xyz/sdk/x402": () => x402,
  // The routes sign with a test key here, so the client can't expect the key of pq402.com.
  "@pq402xyz/sdk": () => ({
    ...sdk,
    createSessionClient: (options: sdk.SessionClientOptions) => sdk.createSessionClient({ ...options, receiptKey: sdk.bytesToBase64(receiptKey.publicKey) }),
    verifyReceipt: (input: unknown, options: sdk.VerifyReceiptOptions) => sdk.verifyReceipt(input, { ...options, trustedKeys: receiptKey.publicKey }),
    verifyCheckoutReceipt: (record: sdk.CheckoutReceipt) => sdk.verifyCheckoutReceipt(record, receiptKey.publicKey),
  }),
  "@pq402xyz/sdk/react": () => reactEntry,
  "react/jsx-runtime": () => from("../packages/sdk")("react/jsx-runtime"),
  "@pq402xyz/sdk/agents": () => agents,
  "@pq402xyz/sdk/express": () => expressAdapter,
  "@pq402xyz/sdk/hono": () => ({
    ...honoAdapter,
    pq402Middleware: (options: honoAdapter.PQ402Options) => honoAdapter.pq402Middleware({ ...options, receiptKey: sdk.bytesToBase64(receiptKey.publicKey) }),
  }),
  "@pq402xyz/sdk/next": () => ({
    ...nextAdapter,
    requireReceipt: (options: nextAdapter.RequireReceiptOptions, handler: () => Response) => nextAdapter.requireReceipt({ ...options, trustedKeys: receiptKey.publicKey }, handler),
  }),
  "node:fs/promises": () => createRequire(import.meta.url)("node:fs/promises"),
  hono: () => from("hono-paywall")("hono"),
  "hono/bearer-auth": () => from("hono-paywall")("hono/bearer-auth"),
  "hono/body-limit": () => from("hono-paywall")("hono/body-limit"),
  "hono/cors": () => from("hono-paywall")("hono/cors"),
  "@hono/node-server": () => from("hono-paywall")("@hono/node-server"),
  express: () => from("express-paywall")("express"),
  fastify: () => createRequire(import.meta.url)("fastify"),
};
let logged: unknown[][];
type Exports = Record<string, never>;
const AsyncFunction = (async () => undefined).constructor as new (...args: string[]) => (...args: unknown[]) => Promise<unknown>;
async function run(code: string): Promise<Exports> {
  const js = ts.transpileModule(code.replaceAll("YOUR_SOLANA_ADDRESS", seller), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports = {} as Exports;
  const log = (...line: unknown[]) => logged.push(line);
  const console = { log, warn: log };
  await new AsyncFunction("require", "exports", "console", js)((name: string) => modules[name]!(), exports, console);
  return exports;
}

let edgenet: ReturnType<typeof fakeEdgenet>;
let sites: Record<string, (request: Request) => Response | Promise<Response>>;
beforeEach(() => {
  vi.resetModules();
  logged = [];
  sites = {};
  edgenet = fakeEdgenet();
  const seed = (n: number) => sdk.bytesToBase64(fill(n));
  const env = { PQ402_MLDSA44_SEED: seed(1), PQ402_MLDSA65_SEED: seed(3), PQ402_AUTO_AIRDROP: "false", AGENT_SEED: sdk.bytesToHex(fill(2)) };
  const unset = ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "PQ402_PAY_TO", "PQ402_EDGENET_RPC_URL", "VERCEL"];
  for (const name of unset) vi.stubEnv(name, "");
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  delete (globalThis as { __pq402Facilitator?: unknown }).__pq402Facilitator;
  delete (globalThis as { __pq402Pay?: unknown }).__pq402Pay;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const { host, pathname } = new URL(request.url);
    if (host === "edgenet.solana.com") return edgenet.fetch(input as string, init);
    if (host === "api.mainnet-beta.solana.com") {
      const { method } = (await request.json()) as { method: string };
      const epoch = { absoluteSlot: 9, blockHeight: 8, epoch: 1, slotIndex: 1, slotsInEpoch: 10 };
      return Response.json({ result: method === "getEpochInfo" ? epoch : [{ slot: 9, prioritizationFee: 7 }] });
    }
    if (host === "pq402.com") {
      const { file, params } = route(pathname.replace("/api/v1", ""));
      const handlers = (await import(file)) as Record<string, (request: Request, context: object) => Promise<Response>>;
      return handlers[request.method]!(request, { params: Promise.resolve(params) });
    }
    const site = sites[host];
    if (!site) throw new Error(`Unexpected request to ${host}`);
    return site(request);
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Asks for the price, pays it and returns the answer. */
async function buy(url: string) {
  expect((await fetch(url)).status).toBe(402);
  const response = await sdk.createPq402Client({ keys: { agent: wallet(2) }, fetch }).fetch(url);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ report: expect.stringMatching(/paid content/i), transaction: expect.stringMatching(/^[0-9a-f]{64}$/) });
  expect(edgenet.sent).toHaveLength(1);
}

it("the first payment prints the status, the transaction and a checked receipt, and the receipts page accepts it", async () => {
  const seen: Response[] = [];
  const inner = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => { const answer = await inner(input, init); seen.push(answer.clone()); return answer; });
  await run(snippets.pay);
  expect(logged).toEqual([[200, expect.stringMatching(/^[0-9a-f]{64}$/)], ["The receipt is valid"]]);
  const { readPayment } = (await run(receiptCheck)) as unknown as { readPayment: (untrusted: unknown) => { amount: string } };
  const header = seen.map((answer) => answer.headers.get(sdk.HEADER_PQ402_RECEIPT)).find(Boolean);
  expect(readPayment(header)).toMatchObject({ amount: "1000" });
});

it("the seller's receipt check refuses a payment to somebody else, and every payment until payTo is filled in", async () => {
  /** A genuine receipt for the same URL and price, with `payTo` as the one who was paid. */
  const receiptFor = async (payTo: string) => {
    const { GET, POST } = (await run(snippets.tabNext.replace("YOUR_SOLANA_ADDRESS", payTo))) as Record<string, (request: Request) => Promise<Response>>;
    sites["shop.example"] = (request) => (request.method === "GET" ? GET! : POST!)(request);
    const response = await sdk.createPq402Client({ keys: { agent: wallet(2) }, fetch }).fetch("https://shop.example/api/report");
    expect(response.status).toBe(200);
    return response.headers.get(sdk.HEADER_PQ402_RECEIPT);
  };
  const load = async (code: string) => ((await run(code)) as unknown as { readSale: (untrusted: unknown) => object }).readSale;
  const own = await receiptFor(seller);
  const other = await receiptFor(sdk.base58Encode(wallet(6).address));
  const readSale = await load(receiptSale);
  expect(readSale(own)).toMatchObject({ payTo: seller, resource: "https://shop.example/api/report" });
  expect(() => readSale(other)).toThrow(/^pay_to_mismatch$/);
  // `run` fills the placeholder in, unless it is split.
  const unfilled = await load(receiptSale.replace('"YOUR_SOLANA_ADDRESS"', '"YOUR_SOLANA_" + "ADDRESS"'));
  expect(() => unfilled(own)).toThrow(/^pay_to_mismatch$/);
});

it.each([["standard", paywallStandard], ["CORS", paywallCors]])("the %s server listens on Node.js and can be paid", async (_name, code) => {
  let server: { fetch: (request: Request) => Response | Promise<Response>; port: number } | undefined;
  const real = modules["@hono/node-server"]!;
  modules["@hono/node-server"] = () => ({ serve: (options: typeof server) => { server = options; } });
  try { await run(code); } finally { modules["@hono/node-server"] = real; }
  expect(server?.port).toBe(3000);
  sites["shop.example"] = (request) => server!.fetch(request);
  const response = await sdk.createPq402Client({ keys: { agent: wallet(2) }, fetch }).fetch("https://shop.example/report");
  expect([response.status, await response.json()]).toMatchObject([200, { transaction: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
});

it.each([["Fastify", paywallFastify], ["node:http", paywallNode]])("the %s server can be paid", async (_name, code) => {
  const servers: Server[] = [];
  modules["node:http"] = () => ({ createServer: (listener: RequestListener) => { const server = createServer(listener); servers.push(server); return server; } });
  const { app } = (await run(code.replace("3000", "0").replace("const app", "export const app"))) as unknown as { app?: { server: Server; ready(): Promise<unknown>; close(): Promise<unknown> } };
  const server = app?.server ?? servers[0]!;
  try {
    await app?.ready();
    if (!server.listening) await once(server, "listening");
    const { port, family } = server.address() as AddressInfo;
    const address = family === "IPv6" ? "[::1]" : "127.0.0.1"; // Fastify listens on localhost, which can be either.
    sites["shop.example"] = async (request) => {
      const { pathname, search } = new URL(request.url);
      const body = request.method === "POST" ? await request.text() : undefined;
      return realFetch(`http://${address}:${port}${pathname}${search}`, { method: request.method, headers: request.headers, body });
    };
    expect((await fetch("https://shop.example/other")).status).toBe(404);
    // This paywall would charge a HEAD request that carries a payment.
    expect((await fetch("https://shop.example/report", { method: "HEAD" })).status).toBe(404);
    const response = await sdk.createPq402Client({ keys: { agent: wallet(2) }, fetch }).fetch("https://shop.example/report?page=1");
    expect([response.status, await response.json()]).toEqual([200, { report: "paid content", transaction: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    const receipt = sdk.decodeHeaderJson(response.headers.get(sdk.HEADER_PQ402_RECEIPT)!);
    expect(sdk.verifyReceipt(receipt, { trustedKeys: receiptKey.publicKey, payTo: seller, resource: "https://shop.example/report?page=1" }).valid).toBe(true);
  } finally {
    server.closeAllConnections();
    if (app) await app.close();
    else server.close();
    delete modules["node:http"];
  }
});

type Taken = { result: "paid" | "refused" | "unproven" | "unclear"; reason?: string; transaction: string | null; headers?: Record<string, string> };
type ByHand = { paymentTerms: (url: string) => Promise<sdk.PaymentRequired>; takePayment: (payment: sdk.PaymentPayload, offer: sdk.PaymentRequirements, url: string) => Promise<Taken> };
const byHand = async () => ({ ...(await run(paywallTerms)), ...(await run(paywallByHand)) }) as unknown as ByHand;

it("terms and settlement by hand: the buyer can pay them, and gets a valid receipt", async () => {
  const { paymentTerms, takePayment } = await byHand();
  const taken: Taken[] = [];
  let used: sdk.PaymentPayload | undefined;
  sites["shop.example"] = async (request) => {
    const terms = await paymentTerms(request.url);
    if (request.method === "GET") return Response.json(terms, { status: 402, headers: { "PAYMENT-REQUIRED": sdk.encodeHeaderJson(terms) } });
    used = ((await request.json()) as { paymentPayload: sdk.PaymentPayload }).paymentPayload;
    const outcome = await takePayment(used, terms.accepts[0]!, request.url);
    taken.push(outcome);
    if (outcome.result === "paid") return Response.json({ report: "paid content" }, { headers: outcome.headers });
    return Response.json({ ...terms, error: outcome.reason }, { status: 402 });
  };
  const url = "https://shop.example/report";
  const response = await sdk.createPq402Client({ keys: { agent: wallet(2) }, fetch }).fetch(url);
  expect([taken.map(({ result }) => result), response.status, await response.json()]).toEqual([["paid"], 200, { report: "paid content" }]);
  const receipt = sdk.decodeHeaderJson<sdk.SignedDeliveryReceipt>(response.headers.get("X-PQ402-RECEIPT")!);
  expect(sdk.verifyReceipt(receipt, { trustedKeys: receiptKey.publicKey, payTo: seller, resource: url }).valid).toBe(true);
  const { transaction } = receipt.fields;
  expect(response.headers.get("X-PQ402-TRANSACTION")).toBe(transaction);
  expect(sdk.decodeHeaderJson(response.headers.get("PAYMENT-RESPONSE")!)).toMatchObject({ success: true, transaction, receiptHash: receipt.hash });
  await fetch(url, { method: "POST", body: JSON.stringify({ paymentPayload: used }) });
  expect(taken[1]).toEqual({ result: "refused", reason: "transaction_replayed", transaction });
});

it("settlement by hand: only a clear refusal counts as one, and an old receipt proves nothing", async () => {
  const { paymentTerms, takePayment } = await byHand();
  const url = "https://shop.example/report";
  const offer = (await paymentTerms(url)).accepts[0]!;
  const settle = globalThis.fetch;
  let buyer = 10;
  /** Pays from a new wallet, so that no transaction is the same, and changes what the facilitator answers. */
  const pay = async (answer: (settled: sdk.SettleResult) => Response | Promise<Response>) => {
    let payment: sdk.PaymentPayload | undefined;
    sites["shop.example"] = async (request) => {
      if (request.method === "GET") return Response.json({ x402Version: 2, resource: { url }, accepts: [offer] }, { status: 402 });
      payment = ((await request.json()) as { paymentPayload: sdk.PaymentPayload }).paymentPayload;
      return new Response(null, { status: 204 });
    };
    await sdk.createPq402Client({ keys: { agent: wallet(buyer++) }, fetch: settle }).fetch(url);
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => answer((await (await settle(input, init)).json()) as sdk.SettleResult));
    return takePayment(payment!, offer, url);
  };
  let first: sdk.SettleResult | undefined;
  const { transaction, ...paid } = await pay((settled) => { first = settled; return Response.json(settled); });
  expect([paid.result, transaction]).toEqual(["paid", first!.transaction]);

  const id = expect.stringMatching(/^[0-9a-f]{64}$/);
  const mismatch = { result: "unproven", reason: "transaction_mismatch", transaction: id };
  const old = await pay(() => Response.json(first)); // A genuine receipt for the same price and URL.
  expect(old).toEqual(mismatch);
  expect(old.transaction).not.toBe(transaction);
  expect(await pay((settled) => Response.json({ ...settled, receipt: first!.receipt }))).toEqual(mismatch);
  expect(await pay((settled) => Response.json({ ...settled, transaction: first!.transaction }))).toEqual(mismatch);
  expect(await pay(({ receipt: _, ...settled }) => Response.json(settled))).toEqual({ result: "unproven", reason: expect.any(String), transaction: id });

  expect(await pay(() => Response.json({ success: false, errorReason: "settlement_failed" }, { status: 402 }))).toEqual({ result: "refused", reason: "settlement_failed", transaction: id });
  const unclear = [() => Response.json({ success: false }), () => Response.json({ error: "rate" }, { status: 500 }), () => Response.json(null), () => new Response("<html>", { status: 504 }), () => Promise.reject(new Error("reset"))];
  for (const answer of unclear) expect(await pay(answer)).toEqual({ result: "unclear", transaction: id });

  vi.stubGlobal("fetch", () => { throw new Error("Nothing may be sent"); });
  expect(await takePayment({} as sdk.PaymentPayload, offer, url)).toEqual({ result: "refused", reason: "invalid_payload", transaction: null });
});

it("Next.js", async () => {
  const { GET, POST } = (await run(snippets.tabNext)) as Record<string, (request: Request) => Promise<Response>>;
  sites["shop.example"] = (request) => (request.method === "GET" ? GET! : POST!)(request);
  await buy("https://shop.example/api/report");
});

it("Hono", async () => {
  const { default: app } = (await run(snippets.tabHono.replace("serve({ fetch: app.fetch, port: 3000 });", "export default app;"))) as unknown as { default: { fetch: (request: Request) => Promise<Response> } };
  sites["shop.example"] = (request) => app.fetch(request);
  await buy("https://shop.example/report");
});

it.each([
  ["Express", snippets.tabExpress.replace("app.listen(3000);", "export { app };")],
  ["the Express example", readFileSync(resolve(root, "examples/express-paywall/src/server.ts"), "utf8").replace(/^app\.listen\(.*$/m, "export { app };")],
])("%s", async (_name, code) => {
  vi.stubEnv("PQ402_PAY_TO", seller);
  const { app } = (await run(code)) as unknown as { app: RequestListener };
  const server = createServer(app);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    sites[host] = (request) => realFetch(request);
    await buy(`http://${host}/report`);
    // Nothing is there, so nothing may have a price.
    expect((await realFetch(`http://${host}/report/typo`)).status).toBe(404);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

it("access by receipt: buy the report, then come back for the download", async () => {
  const shop = (await run(snippets.tabNext)) as Record<string, (request: Request) => Promise<Response>>;
  const { GET } = (await run(snippets.accessServer)) as Record<string, (request: Request, context: object) => Promise<Response>>;
  sites["shop.example"] = (request) => (new URL(request.url).pathname === "/api/download" ? GET!(request, {}) : shop[request.method]!(request));
  const paid = await sdk.createPq402Client({ keys: { agent: wallet(2) }, fetch }).fetch("https://shop.example/api/report");
  const receipt = sdk.decodeHeaderJson<sdk.SignedDeliveryReceipt>(paid.headers.get(sdk.HEADER_PQ402_RECEIPT)!);
  const { download } = (await run(snippets.accessClient)) as unknown as { download: (receipt: sdk.SignedDeliveryReceipt, agent: sdk.TxV2Signer) => Promise<Response> };
  const answer = await download(receipt, wallet(2));
  expect([answer.status, await answer.json()]).toEqual([200, { file: "paid content", paidBy: receipt.fields.payer }]);
  const copied = await fetch("https://shop.example/api/download", { headers: { [sdk.HEADER_PQ402_RECEIPT]: paid.headers.get(sdk.HEADER_PQ402_RECEIPT)! } });
  expect([copied.status, await copied.json()]).toMatchObject([401, { error: "proof_required" }]);
});

it("AI agents", async () => {
  const { runTool, tool } = (await run(snippets.tabAgents)) as unknown as { runTool: (args: unknown) => Promise<string>; tool: agents.Pq402Tool };
  for (const definition of [tool.anthropic, tool.openai, tool.openaiChat]) expect(JSON.stringify(definition)).toContain("pay_and_fetch");
  const url = "https://pq402.com/api/v1/demo/protected";
  const answer = JSON.parse(await runTool({ url, method: "GET" })) as { ok: boolean; payment: { amount: string } };
  expect(answer).toMatchObject({ payment: { amount: "1000" } });
  expect(edgenet.sent).toHaveLength(1);
  expect(JSON.parse(await runTool({ url: "https://other.example/", method: "GET" }))).toMatchObject({ ok: false, error: { code: "origin_not_allowed" } });
});

/** Changes the answer to each request that carries a payment, after the seller has handled it. Returns the payments. */
function afterPaying(change: (response: Response) => Response): string[] {
  const real = fetch;
  const sent: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { paymentPayload } = (typeof init?.body === "string" ? JSON.parse(init.body) : {}) as { paymentPayload?: sdk.PaymentPayload };
    const response = await real(input, init);
    if (!paymentPayload) return response;
    sent.push(sdk.computeTransactionId(sdk.base64ToBytes((paymentPayload.payload as { transaction: string }).transaction)));
    return change(response);
  });
  return sent;
}
const lost = (): Response => { throw new TypeError("fetch failed"); };

it("an agent's own tool names the transaction, also if its answer is lost or unclear", async () => {
  const { paidFetch } = (await run(snippets.agentTool)) as unknown as { paidFetch: (input: { url: string }) => Promise<object> };
  const url = "https://pq402.com/api/v1/demo/protected";
  let change = (response: Response) => response;
  const sent = afterPaying((response) => change(response));
  expect(await paidFetch({ url })).toEqual({ status: 200, transaction: sent[0], receiptProblem: null, body: expect.any(String) });
  for (change of [lost, () => new Response("{}", { status: 500 }), () => new Response("{}", { status: 402 })]) {
    const answer = await paidFetch({ url });
    expect(answer).toMatchObject({ error: "payment_outcome_unknown", transaction: sent.at(-1), message: expect.stringContaining("Don't pay again") });
  }
  expect(sent).toHaveLength(4);
  expect(await paidFetch({ url: "https://other.example/" })).toEqual({ error: "host_not_allowed" });
});

it("the spending policy pays until its limit, freezes, stops, and keeps all of it in the file after a restart", async () => {
  const dir = mkdtempSync(resolve(tmpdir(), "pq402-docs-"));
  try {
    const { fileStore } = (await run(samples.agentPolicyStore)) as unknown as { fileStore: (path: string) => agents.PolicyStore };
    const store = fileStore(resolve(dir, "policy.json"));
    expect(await store.read()).toBeNull();
    // What the page says to add for a restart.
    const code = samples.agentPolicy.replace("  freezeAfter: 3,", "  store,\n  freezeAfter: 3,").replace("  policy,\n", "  policy,\n  signer,\n");
    modules["test:own"] = () => ({ store, signer: wallet(2) });
    const start = async () => (await run(`import { store, signer } from "test:own";\n${code}`)) as unknown as { policy: agents.SpendingPolicy; tool: agents.Pq402Tool };
    const url = "https://pq402.com/api/v1/demo/protected";
    const first = await start();
    expect(await first.tool.execute({ url, method: "GET" })).toMatchObject({ ok: true, error: null });
    const used = async (policy: agents.SpendingPolicy) => (await policy.status()).limits.map(({ seller, used }) => [seller, used]);
    expect(await used(first.policy)).toEqual([[null, "1000"], ["https://pq402.com", "1000"]]);
    await first.policy.stop();

    const second = await start();
    expect((await second.policy.status()).state).toBe("stopped");
    expect((await second.tool.execute({ url, method: "GET" })).error?.code).toBe("policy_stopped");
    // The three lines of the page, with this policy.
    await run(`import { store } from "test:own";\n${samples.agentPolicy.replace("  freezeAfter: 3,", "  store,\n  freezeAfter: 3,")}\n${samples.agentPolicyControl}`);
    expect(logged.at(-1)).toEqual([expect.objectContaining({ state: "stopped" })]);
    const third = await start();
    expect((await third.policy.status()).state).toBe("active");
    expect(await used(third.policy)).toEqual([[null, "1000"], ["https://pq402.com", "1000"]]);
    expect(edgenet.sent).toHaveLength(1);

    const payment = { seller: "https://pq402.com", network: "test", asset: "SOL", amount: 5_000_000n } as const;
    for (let i = 0; i < 3; i += 1) await expect(third.policy.reserve(payment)).rejects.toMatchObject({ code: "over_seller_limit" });
    await expect(third.policy.reserve({ ...payment, amount: 1n })).rejects.toMatchObject({ code: "policy_frozen" });
    await third.policy.resume();
    // Real money has no limit in the example, so it is refused.
    await expect(third.policy.reserve({ ...payment, network: "mainnet", amount: 1n })).rejects.toMatchObject({ code: "over_day_limit" });
  } finally {
    delete modules["test:own"];
    rmSync(dir, { recursive: true, force: true });
  }
});

it("owner-signed limits: buy, be refused, and learn that an outcome is unknown", async () => {
  vi.stubEnv("OWNER_SEED", sdk.bytesToHex(fill(8)));
  const { signLimits } = (await run(samples.policySign)) as unknown as { signLimits: (key: string) => object };
  const { buyEpoch } = (await run(samples.policyPay)) as unknown as { buyEpoch: (certificate: object) => Promise<object> };
  const certificate = signLimits(sdk.bytesToBase64(wallet(2).publicKey));
  let change = (response: Response) => response;
  const sent = afterPaying((response) => change(response));
  expect(await buyEpoch(certificate)).toMatchObject({ ok: true, transaction: sent[0], session: { spent: "1000000" } });
  await expect(buyEpoch({})).rejects.toThrow("Not paid. certificate_invalid: ");
  change = () => Response.json({ error: "settlement_failed", reservationHeld: false }, { status: 402 });
  await expect(buyEpoch(certificate)).rejects.toThrow("Not paid. settlement_failed: it wasn't settled");
  for (change of [
    lost,
    () => new Response("bad gateway", { status: 502 }),
    () => Response.json({ error: "settlement_failed", reservationHeld: true }, { status: 402 }),
    // The same payment arrived twice, and only the second answer came back.
    () => Response.json({ error: "payment_already_used", message: "It counts once." }, { status: 403 }),
  ]) {
    const error = await buyEpoch(certificate).then(() => expect.fail("expected an error"), (cause: unknown) => cause as Error);
    expect(error.message).toBe(`Outcome unknown. Don't pay again. Look up transaction ${sent.at(-1)}`);
  }
});

it("ML-KEM-768", async () => {
  await run(snippets.tabKem);
  expect(logged).toEqual([[expect.objectContaining({ mainnet: expect.anything() })]]);
});

it("sessions", async () => {
  await run(snippets.tabSessions);
  expect(logged).toEqual([
    [expect.objectContaining({ slot: 675454 }), expect.stringMatching(/^10000 lamports, [\d.]+ ms$/)],
    ["990000 lamports refunded", expect.stringMatching(/^[0-9a-f]{64}$/)],
  ]);
  expect(edgenet.sent).toHaveLength(2);
});

it("webhooks, from the sender to the receiver", async () => {
  const sender = sdk.deriveMlDsa65Keypair(fill(7));
  vi.stubEnv("WEBHOOK_PUBLIC_KEY", sdk.bytesToBase64(sender.publicKey));
  vi.stubEnv("WEBHOOK_SECRET_KEY", sdk.bytesToBase64(sender.secretKey));
  const { POST } = (await run(snippets.tabWebhooks)) as Record<string, (request: Request) => Promise<Response>>;
  const { notify } = (await run(snippets.webhookSend)) as Record<string, (url: string, event: object) => Promise<Response>>;
  let sent: Request;
  sites["shop.example"] = (request) => { sent = request.clone(); return POST!(request); };
  expect((await notify!("https://shop.example/api/webhook", { transaction: "abc" })).status).toBe(204);
  expect(logged).toEqual([[expect.any(String), { transaction: "abc" }]]);
  const again = await POST!(sent!.clone());
  expect([again.status, await again.json()]).toEqual([400, { error: "duplicate_event" }]);
  const changed = await POST!(new Request(sent!.url, { method: "POST", headers: sent!.headers, body: "{}" }));
  expect(await changed.json()).toEqual({ error: "invalid_signature" });
});

it("PQ402 Pay: a link, and an agent that pays it", async () => {
  await run(snippets.sellLink);
  expect(logged).toEqual([["Share this:", expect.stringMatching(/^https:\/\/pq402\.com\/pay\/pl_\w{16}$/)], ["Merchant token:", expect.stringMatching(/^pqm_[\w-]{43}$/)]]);
  const id = String(logged[0]![1]).split("/").at(-1)!;
  logged = [];
  await run(snippets.buyCheckout.replace("pl_YOUR_LINK_ID", id));
  expect(logged).toEqual([["Quarterly report", expect.stringMatching(/^[0-9a-f]{64}$/)], [{ valid: true }]]);
});

it("PQ402 Pay: a session, and the webhook that delivers it once", async () => {
  vi.stubEnv("PQ402_MERCHANT_TOKEN", sdk.generateMerchantToken());
  vi.stubEnv("PQ402_RECEIPT_KEY", sdk.bytesToBase64(receiptKey.publicKey));
  const { startCheckout } = (await run(snippets.sellSession)) as unknown as { startCheckout: (order: object) => Promise<{ checkoutId: string; url: string }> };
  // `next build` refuses a route file that exports anything else.
  expect(Object.keys(await run(snippets.sellWebhook))).toEqual(["POST"]);
  const { POST, checkouts } = (await run(snippets.sellWebhook.replace("const checkouts", "export const checkouts"))) as unknown as { POST: (request: Request) => Promise<Response>; checkouts: Map<string, object> };
  const sent: Array<[string, RequestInit]> = [];
  hook.deliver = async (url, init) => { sent.push([url, init]); return (await POST(new Request(url, init))).status; };

  const order = { id: "A-1", name: "Quarterly report", lamports: 2_000_000 };
  const { checkoutId, url } = await startCheckout(order);
  expect(await startCheckout(order)).toEqual({ checkoutId, url }); // The same key, so the same session.
  checkouts.set(checkoutId, { orderId: order.id, paid: false });
  const paid = await sdk.payCheckout(url, { signer: wallet(2) });
  expect(sent.map(([to]) => to)).toEqual(["https://shop.example/api/pq402"]);
  await POST(new Request(...sent[0]!));
  expect(logged).toEqual([["Deliver", "A-1", paid.receipt.fields.transaction]]);
  const forged = await POST(new Request(sent[0]![0], { ...sent[0]![1], body: "{}" }));
  expect(forged.status).toBe(400);

  // Somebody else's checkout with this webhook address and order ID is signed too, and delivers nothing.
  vi.stubEnv("PQ402_MERCHANT_TOKEN", sdk.generateMerchantToken());
  await sdk.payCheckout((await startCheckout({ ...order, lamports: 1_000_000 })).url, { signer: wallet(4) });
  expect(sent).toHaveLength(2);
  expect(logged).toHaveLength(1);
});

it("PQ402 Pay: agent credits, charged by the seller's own server", async () => {
  const { link } = await sdk.createPaymentLink({
    mode: "agent-credits", merchantName: "Example Shop", title: "Credits", network: "solana-edgenet-pq", asset: "SOL", payTo: seller,
    lineItems: [{ description: "Credit", quantity: 1, unitAmount: "2000000" }],
  });
  const { credit } = await sdk.payCheckout(link.id, { signer: wallet(2) });
  const { addCredit, charge } = (await run(snippets.sellCredits)) as unknown as {
    addCredit: (data: object) => void; charge: (voucher: sdk.SignedSessionVoucher, input: unknown, lamports: bigint) => { ok: boolean; error?: string };
  };
  const input = { q: "solana" };
  const { network, facilitator } = credit!.open.fields;
  const voucher = (nonce: number, amount: string) => sdk.signSessionVoucher({
    network, facilitator, sessionId: sdk.sessionIdOf(credit!.open.fields), nonce, amount, endpoint: "search", requestHash: sdk.sessionRequestHash("search", input),
  }, credit!.key);
  expect(charge(voucher(1, "500000"), input, 500_000n)).toEqual({ ok: false, error: "unknown_credit" });
  addCredit({ credit: credit!.open });
  expect(charge(voucher(1, "500000"), input, 500_000n)).toMatchObject({ ok: true });
  addCredit({ credit: credit!.open }); // Delivered twice: the credit isn't refilled.
  expect(charge(voucher(1, "500000"), { q: "other" }, 500_000n)).toMatchObject({ ok: false });
  expect(charge(voucher(2, "2500000"), input, 2_000_000n)).toMatchObject({ ok: false });
  expect(charge(voucher(2, "2000000"), input, 1_500_000n)).toMatchObject({ ok: true });
});

it("PQ402 Pay: the React button renders on a server", async () => {
  const { BuyButton } = (await run(snippets.sellReact)) as unknown as { BuyButton: unknown };
  const sdkRequire = from("../packages/sdk");
  const { createElement } = sdkRequire("react") as { createElement: (type: unknown, props: object) => object };
  const { renderToStaticMarkup } = sdkRequire("react-dom/server") as { renderToStaticMarkup: (element: object) => string };
  expect(renderToStaticMarkup(createElement(BuyButton, { linkId: "pl_1111111111111111" }))).toBe('<button type="button" aria-haspopup="dialog">Buy the report</button>');
});

it("PQ402 Pay: an agent tool signs nothing for a checkout that needs more than a payment", async () => {
  const link = (change: object) => sdk.createPaymentLink({
    merchantName: "Example Shop", title: "Report", network: "solana-edgenet-pq", asset: "SOL", payTo: seller, mode: "product",
    lineItems: [{ description: "Report", quantity: 1, unitAmount: "2000000" }], ...change,
  } as Parameters<typeof sdk.createPaymentLink>[0]);
  const signed = vi.fn();
  const tool = agents.createPq402Tool({ allowedOrigins: ["https://pq402.com"], maxPerCall: 5_000_000n, budget: 20_000_000n, signer: wallet(2), beforeEdgenetSign: signed });
  const buy = async (change: object) => tool.execute({ url: `https://pq402.com/api/v1/pay/${(await link(change)).link.id}`, method: "GET" });
  for (const change of [{ customerFields: { email: "required" } }, { mode: "agent-credits" }]) {
    expect(await buy(change)).toMatchObject({ status: null, error: { code: "checkout_needs_more" }, payment: null });
  }
  expect(signed).not.toHaveBeenCalled();
  expect(tool.budget()[0]!.reserved).toBe("0");
  expect(await buy({})).toMatchObject({ ok: true, payment: { paid: "yes" } });
});

it("the standard x402 samples pay, and send the same payment again if the answer got lost", async () => {
  const network = x402.NETWORK_SOLANA_MAINNET;
  const usdc = x402.EXACT_USDC[network];
  const chain = await startSvmChain({ genesisHash: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" });
  try {
    const [sponsor, buyer, shop] = [chain.createWallet(1), chain.createWallet(2), chain.createWallet(3)];
    chain.airdrop(sponsor.address, 1_000_000_000n);
    chain.createMint({ address: usdc, decimals: 6 });
    await chain.createTokenAccount(buyer.address, usdc, 1_000_000n);
    await chain.createTokenAccount(shop.address, usdc, 0n);
    const facilitator = x402.createExactFacilitator({ network, feePayer: sponsor.secretKey, rpcUrl: chain.url, store: new SharedStore(), assets: { [usdc]: 10_000n }, feeBudget: { lamports: 1_000_000n } });
    const paywall = sdk.createPaywall({ networks: [], exact: x402.standardExact({ network, amount: 10_000, payTo: shop.address, facilitator }) });
    let lost = 0;
    let silent = false;
    sites[new URL(chain.url).host] = (request) => chain.fetch(request);
    sites["api.example.com"] = async (request) => {
      const answer = await paywall(request, () => new Response("content"));
      if (request.headers.has("payment-signature") && lost > 0) {
        lost -= 1;
        throw new TypeError("connection lost");
      }
      if (silent) answer.headers.delete("payment-response");
      return answer;
    };
    vi.stubEnv("MAINNET_RPC_URL", chain.url);
    const { agentFetch } = (await run(samples.agentExact)) as unknown as { agentFetch: (wallet: sdk.MainnetWallet, key: sdk.MlDsaKeypair) => typeof fetch };
    expect(await (await agentFetch(sdk.mainnetWalletFromSecretKey(buyer.secretKey), sdk.generateMlDsa65Keypair())("https://api.example.com/a")).text()).toBe("content");
    expect(logged).toEqual([["yes", "10000", expect.any(String)]]);
    const { buy: buyExact } = (await run(samples.buyExact)) as unknown as { buy: (url: string, secretKey: Uint8Array) => Promise<Response> };
    expect(await (await buyExact("https://api.example.com/b", buyer.secretKey)).text()).toBe("content");
    lost = 1;
    // Its content went to the broken connection, so this must not look like a success.
    await expect(buyExact("https://api.example.com/c", buyer.secretKey)).rejects.toThrow(/^The seller answered 409, paid: yes, transaction: [1-9A-HJ-NP-Za-km-z]{80,}$/);
    expect(lost).toBe(0);
    expect(await chain.tokenBalance(shop.address, usdc)).toBe(30_000n);
    // What was delivered isn't thrown away, even if the seller doesn't name the transaction.
    silent = true;
    expect(await (await buyExact("https://api.example.com/d", buyer.secretKey)).text()).toBe("content");
    expect(logged.at(-1)).toEqual(["Unknown outcome: no transaction named"]);
  } finally {
    await chain.close();
  }
});

it("a facilitator of your own settles over HTTP, and only for whoever has the token", async () => {
  const network = x402.NETWORK_SOLANA_MAINNET;
  const usdc = x402.EXACT_USDC[network];
  const chain = await startSvmChain({ genesisHash: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" });
  const real = { sdk: modules["@pq402xyz/sdk"]!, node: modules["@hono/node-server"]! };
  try {
    const [sponsor, buyer, shop] = [chain.createWallet(1), chain.createWallet(2), chain.createWallet(3)];
    chain.airdrop(sponsor.address, 1_000_000_000n);
    chain.createMint({ address: usdc, decimals: 6 });
    await chain.createTokenAccount(buyer.address, usdc, 1_000_000n);
    await chain.createTokenAccount(shop.address, usdc, 0n);
    sites[new URL(chain.url).host] = (request) => chain.fetch(request);
    vi.stubEnv("MAINNET_RPC_URL", chain.url);
    vi.stubEnv("FEE_PAYER_SECRET", JSON.stringify([...sponsor.secretKey]));
    vi.stubEnv("FACILITATOR_TOKEN", "a-test-token");
    modules["@pq402xyz/sdk"] = () => ({ ...(real.sdk() as object), RedisRestPaymentStore: SharedStore });
    const own = (code: string) => run(code.replace("YOUR_MAINNET_WALLET", shop.address));
    const facilitator = await own(exactFacilitator);
    modules["./facilitator.js"] = () => facilitator;
    let server: { fetch: (request: Request) => Response | Promise<Response>; port: number } | undefined;
    modules["@hono/node-server"] = () => ({ serve: (options: typeof server) => { server = options; } });
    await run(exactFacilitatorServer);
    expect(server?.port).toBe(3001);
    const asked: string[] = [];
    sites["facilitator.example"] = (request) => { asked.push(new URL(request.url).pathname); return server!.fetch(request); };

    const { exact } = (await own(exactFacilitatorClient)) as unknown as { exact: ReturnType<typeof x402.standardExact> };
    const paywall = sdk.createPaywall({ networks: [], exact });
    sites["api.example.com"] = (request) => paywall(request, () => new Response("content"));
    const { buy: buyExact } = (await run(samples.buyExact)) as unknown as { buy: (url: string, secretKey: Uint8Array) => Promise<Response> };
    expect(await (await buyExact("https://api.example.com/a", buyer.secretKey)).text()).toBe("content");
    expect(await chain.tokenBalance(shop.address, usdc)).toBe(10_000n);
    expect(new Set(asked)).toEqual(new Set(["/supported", "/settle"]));

    const ask = (path: string, token?: string, body?: string) =>
      fetch(`https://facilitator.example${path}`, { method: body === undefined ? "GET" : "POST", body, headers: token ? { authorization: `Bearer ${token}` } : {} });
    const supported = await (await ask("/supported", "a-test-token")).json();
    expect(supported).toMatchObject({ kinds: [{ x402Version: 2, scheme: "exact", network }], extensions: [], signers: { [network]: [sponsor.address] } });
    expect(await (await ask("/verify", "a-test-token", "{}")).json()).toMatchObject({ isValid: false });
    for (const token of [undefined, "another"]) {
      for (const [path, body] of [["/supported"], ["/verify", "{}"], ["/settle", "{}"]] as const) expect((await ask(path, token, body)).status, path).toBe(401);
    }
    for (const path of ["/verify", "/settle"]) expect((await ask(path, "a-test-token", JSON.stringify("x".repeat(131_072)))).status, path).toBe(413);

    // Nor is there an offer while the fee payer can't pay.
    vi.stubEnv("FEE_PAYER_SECRET", JSON.stringify([...chain.createWallet(4).secretKey]));
    const empty = await own(exactFacilitator);
    modules["./facilitator.js"] = () => empty;
    await run(exactFacilitatorServer);
    expect(await (await ask("/supported", "a-test-token")).json()).toMatchObject({ kinds: [] });

    // With a wrong token there is no offer, so nobody signs a payment that can't settle.
    vi.stubEnv("FACILITATOR_TOKEN", "another");
    const { exact: refused } = (await own(exactFacilitatorClient)) as unknown as { exact: ReturnType<typeof x402.standardExact> };
    const answer = await sdk.createPaywall({ networks: [], exact: refused })(new Request("https://api.example.com/b"), () => new Response("content"));
    expect([answer.status, await answer.json()]).toEqual([503, { error: "facilitator_unreachable" }]);
  } finally {
    modules["@pq402xyz/sdk"] = real.sdk;
    modules["@hono/node-server"] = real.node;
    delete modules["./facilitator.js"];
    await chain.close();
  }
});
