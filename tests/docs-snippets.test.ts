import { createServer, type RequestListener } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import ts from "typescript";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as sdk from "@pq402xyz/sdk";
import * as agents from "@pq402xyz/sdk/agents";
import * as expressAdapter from "@pq402xyz/sdk/express";
import * as honoAdapter from "@pq402xyz/sdk/hono";
import * as nextAdapter from "@pq402xyz/sdk/next";
import * as snippets from "../apps/web/src/content/snippets.js";
import { fakeEdgenet, fill, wallet } from "./support.js";

/** Runs the code that people copy from /docs, against the real API routes with a stand-in for Edgenet. */
const root = resolve(import.meta.dirname, "..");
const api = resolve(root, "apps/web/src/app/api/v1");
const from = (example: string) => createRequire(resolve(root, `examples/${example}/package.json`));
const realFetch = globalThis.fetch;
const seller = sdk.base58Encode(wallet(5).address);
const receiptKey = sdk.deriveMlDsa65Keypair(fill(3));

const modules: Record<string, () => unknown> = {
  // The routes sign with a test key here, so the client can't expect the key of pq402.com.
  "@pq402xyz/sdk": () => ({
    ...sdk,
    createSessionClient: (options: sdk.SessionClientOptions) => sdk.createSessionClient({ ...options, receiptKey: sdk.bytesToBase64(receiptKey.publicKey) }),
  }),
  "@pq402xyz/sdk/agents": () => agents,
  "@pq402xyz/sdk/express": () => expressAdapter,
  "@pq402xyz/sdk/hono": () => honoAdapter,
  "@pq402xyz/sdk/next": () => nextAdapter,
  hono: () => from("hono-paywall")("hono"),
  express: () => from("express-paywall")("express"),
};
let logged: unknown[][];
type Exports = Record<string, never>;
const AsyncFunction = (async () => undefined).constructor as new (...args: string[]) => (...args: unknown[]) => Promise<unknown>;
async function run(code: string): Promise<Exports> {
  const js = ts.transpileModule(code.replaceAll("YOUR_SOLANA_ADDRESS", seller), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const exports = {} as Exports;
  const console = { log: (...line: unknown[]) => logged.push(line) };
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
      const route = (await import(resolve(api, `.${pathname.replace("/api/v1", "")}`, "route.ts"))) as Record<string, (request: Request) => Promise<Response>>;
      return route[request.method]!(request);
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
  expect(await response.json()).toEqual({ report: "paid content", transaction: expect.stringMatching(/^[0-9a-f]{64}$/) });
  expect(edgenet.sent).toHaveLength(1);
}

it("Next.js", async () => {
  const { GET, POST } = (await run(snippets.tabNext)) as Record<string, (request: Request) => Promise<Response>>;
  sites["shop.example"] = (request) => (request.method === "GET" ? GET! : POST!)(request);
  await buy("https://shop.example/api/report");
});

it("Hono", async () => {
  const { default: app } = (await run(snippets.tabHono)) as unknown as { default: { fetch: (request: Request) => Promise<Response> } };
  sites["shop.example"] = (request) => app.fetch(request);
  await buy("https://shop.example/report");
});

it("Express", async () => {
  const code = snippets.tabExpress.replace("app.listen(3000);", "export { app };");
  const { app } = (await run(code)) as unknown as { app: RequestListener };
  const server = createServer(app);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    sites[host] = (request) => realFetch(request);
    await buy(`http://${host}/report`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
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
