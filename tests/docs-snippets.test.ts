import { createServer, type RequestListener } from "node:http";
import { existsSync, readdirSync } from "node:fs";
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
import * as reactEntry from "@pq402xyz/sdk/react";
import { paywallCors, paywallStandard } from "../apps/web/src/content/docs/samples/accept.js";
import { receiptCheck, receiptSale } from "../apps/web/src/content/docs/samples/agents.js";
import * as snippets from "../apps/web/src/content/snippets.js";
import { fakeEdgenet, fill, wallet } from "./support.js";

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
  hono: () => from("hono-paywall")("hono"),
  "hono/cors": () => from("hono-paywall")("hono/cors"),
  "@hono/node-server": () => from("hono-paywall")("@hono/node-server"),
  express: () => from("express-paywall")("express"),
};
let logged: unknown[][];
type Exports = Record<string, never>;
const AsyncFunction = (async () => undefined).constructor as new (...args: string[]) => (...args: unknown[]) => Promise<unknown>;
async function run(code: string): Promise<Exports> {
  const js = ts.transpileModule(code.replaceAll("YOUR_SOLANA_ADDRESS", seller), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX },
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
  expect(await response.json()).toEqual({ report: "paid content", transaction: expect.stringMatching(/^[0-9a-f]{64}$/) });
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
  const { POST, checkouts } = (await run(snippets.sellWebhook)) as unknown as { POST: (request: Request) => Promise<Response>; checkouts: Map<string, object> };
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
