import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { Validator } from "@seriousme/openapi-schema-validator";
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import {
  base58Encode,
  base64ToBytes,
  bridgeFetch,
  bytesToBase64,
  bytesToUtf8,
  createPaymentPayload,
  customerCommitment,
  createPq402Client,
  createUnlockKey,
  createSessionClient,
  decodeHeaderJson,
  decryptPaidResponse,
  deriveMlDsa65Keypair,
  encodeHeaderJson,
  generateKemKeypair,
  MainnetRpc,
  mainnetWalletFromSecretKey,
  nextPaywall,
  orderDigest,
  payCheckout,
  preparePayment,
  sessionIdOf,
  sessionRequestHash,
  signBridgeAuthorization,
  signSessionClose,
  signSessionOpen,
  signSessionVoucher,
  unlockKeyPair,
  verifyCheckoutReceipt,
  verifyDeliveryReceipt,
  verifySettlementWebhook,
  type CheckoutError,
  type EncryptedResponse,
  type FacilitatorRequest,
  type PayCheckoutOptions,
  type PaymentRequired,
  type SessionVoucherFields,
  type SignedDeliveryReceipt,
  type SignedSessionOpen,
  type SplitPayment,
  type Facilitator,
} from "@pq402xyz/sdk";
import { issueCertificate } from "../apps/web/src/lib/agent-policy.js";
import { FakeMainnet } from "../packages/sdk/test/fake-mainnet.js";
// @ts-expect-error A plain script, with no types.
import { publicSpec } from "./openapi-json.mjs";
import { fakeEdgenet, fakeRedis, fill, readVectors, wallet } from "./support.js";

/** The seller's server, for webhooks. They leave through node:https, not through fetch. */
const seller = vi.hoisted(() => ({ status: 204, received: [] as Array<{ headers: Record<string, string>; body: string }> }));
vi.mock("node:dns/promises", () => ({ lookup: async () => [{ address: "93.184.215.14", family: 4 }] }));
vi.mock("node:https", () => ({
  request: (options: { headers: Record<string, string> }, answer: (response: unknown) => void) => ({
    on: () => undefined,
    destroy: () => undefined,
    end: (body: string) => {
      seller.received.push({ headers: options.headers, body });
      answer({ statusCode: seller.status, on: (event: string, listener: () => void) => { if (event === "end") listener(); } });
    },
  }),
}));

type Json = Record<string, unknown>;
interface Media {
  schema: Json;
  examples?: Record<string, { value: unknown }>;
}
interface DocResponse {
  headers?: Json;
  content?: Record<string, Media>;
}
interface Operation {
  responses: Record<string, DocResponse>;
  "x-rate-limit"?: { requests: number; windowSeconds: number };
  "x-payment-info"?: { price: { mode: string; currency?: string; amount?: string; min?: string; max?: string }; protocols: Array<Record<string, { network?: string }>> };
}
interface Document {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Json> };
}

const root = resolve(import.meta.dirname, "..");
const text = readFileSync(resolve(root, "spec/openapi.yaml"), "utf8");
const doc = parse(text) as Document;

/** A copy whose objects allow no other properties, so a field the document leaves out is an error here. */
const closed = parse(text) as Document;
(function close(node: unknown): void {
  if (!node || typeof node !== "object") return;
  const schema = node as Json;
  if (schema.type === "object" && schema.properties) schema.additionalProperties = false;
  Object.values(schema).forEach(close);
})(closed);

const ajv = new Ajv2020({
  strict: false,
  allErrors: true,
  formats: { uri: (value: string) => URL.canParse(value), "date-time": (value: string) => new Date(value).toISOString() === value },
});
ajv.addSchema(closed as unknown as Json, "openapi");

/** Follows a `$ref` between parts of the document. */
function at(pointer: string): { pointer: string; node: unknown } {
  const node = pointer
    .split("/")
    .slice(1)
    .reduce<unknown>((value, key) => (value as Json)[key.replaceAll("~1", "/").replaceAll("~0", "~")], closed);
  const ref = (node as Json | undefined)?.$ref;
  return typeof ref === "string" ? at(ref.slice(1)) : { pointer, node };
}
const compiled = new Map<string, ValidateFunction>();
function expectValid(pointer: string, value: unknown, label: string) {
  const validate = compiled.get(pointer) ?? ajv.compile({ $ref: `openapi#${pointer}` });
  compiled.set(pointer, validate);
  validate(value);
  expect(validate.errors ?? [], label).toEqual([]);
}

const api = resolve(root, "apps/web/src/app/api/v1");
const routeFiles = readdirSync(api, { recursive: true, encoding: "utf8" }).filter((file) => /(^|\/)route\.tsx?$/.test(file) && !file.startsWith("[...slug]")); // The catch-all answers every unknown path, so it is no endpoint.
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Response | Promise<Response>;
let routes: Record<string, Record<string, Handler>>;
let edgenet: ReturnType<typeof fakeEdgenet>;
let mainnet: (method: string) => unknown;
let store: (command: string[]) => unknown;
let bridge: FakeMainnet;
let github: (url: URL) => Response;
let claude: () => Response;

const base64Seed = (n: number) => bytesToBase64(fill(n));
/** Loads the routes afresh, since they cache answers and count requests in module state. No request leaves the process. */
async function load(env: Record<string, string> = {}) {
  vi.resetModules();
  vi.unstubAllEnvs();
  const names = ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "PQ402_TOKEN_CA"];
  names.push("NEXT_PUBLIC_PQ402_CA", "NEXT_PUBLIC_PQ402_TREASURY", "NEXT_PUBLIC_PQ402_RESERVE", "NEXT_PUBLIC_PQ402_TOKEN_CA", "NEXT_PUBLIC_PQ402_TREASURY_ADDRESS", "NEXT_PUBLIC_PQ402_RESERVE_ADDRESS");
  names.push("PQ402_PAY_TO", "PQ402_EDGENET_RPC_URL", "PQ402_MAINNET_RPC_URL", "PQ402_DEMO_PRICE_LAMPORTS", "VERCEL");
  names.push("ANTHROPIC_API_KEY", "PQ402_AGENT_MODEL", "PQ402_AGENT_DAILY_USD", "PQ402_AGENT_PAY_TO");
  for (const name of names) vi.stubEnv(name, "");
  // The keys the vectors were made with.
  const keys = { PQ402_MLDSA44_SEED: base64Seed(1), PQ402_MLDSA65_SEED: base64Seed(3), PQ402_AUTO_AIRDROP: "false" };
  for (const [name, value] of Object.entries({ ...keys, ...env })) vi.stubEnv(name, value);

  edgenet = fakeEdgenet();
  mainnet = () => {
    throw new Error("Mainnet is down");
  };
  store = () => "OK";
  bridge = new FakeMainnet();
  claude = () => { throw new Error("The model is down"); };
  github = () => { throw new Error("GitHub is down"); };
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    const { host } = new URL(input);
    if (host === "github.com" || host === "codeload.github.com") return github(new URL(input));
    if (host === "edgenet.solana.com") return edgenet.fetch(input, init);
    if (host === "api.anthropic.com") return claude();
    const body = JSON.parse(String(init.body)) as { method: string } & string[];
    if (host === "store.example") return Response.json({ result: store(body) });
    // The chain's own clock, which the shared stand-in doesn't have. Without it, no refusal may say that nothing was charged.
    if (host === "mainnet.test" && body.method === "getAccountInfo") {
      const clock = new DataView(new ArrayBuffer(40));
      clock.setBigUint64(0, BigInt(bridge.height + 1), true);
      clock.setBigInt64(32, BigInt(Math.floor(Date.now() / 1000)), true);
      return Response.json({ jsonrpc: "2.0", id: 1, result: { context: { slot: bridge.height + 1 }, value: { data: [bytesToBase64(new Uint8Array(clock.buffer)), "base64"] } } });
    }
    if (host === "mainnet.test") return bridge.fetch(input, init);
    if (host === "api.mainnet-beta.solana.com") return Response.json({ result: mainnet(body.method) });
    throw new Error(`Unexpected request to ${host}`);
  });
  delete (globalThis as { __pq402Facilitator?: unknown }).__pq402Facilitator;
  delete (globalThis as { __pq402Pay?: unknown }).__pq402Pay;
  delete (globalThis as { __pq402AgentChat?: unknown }).__pq402AgentChat;

  const entries = routeFiles.map(async (file) => [`/${dirname(file).replace(/\[(\w+)\]/g, "{$1}")}`, (await import(resolve(api, file))) as Record<string, Handler>] as const);
  routes = Object.fromEntries(await Promise.all(entries));
}
beforeEach(() => load());
afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const operations = (item: Record<string, Operation>) => Object.entries(item).filter(([method]) => METHODS.includes(method.toUpperCase()));
const produced = new Set<string>();
const sol = (amount: string) => Number(amount) * 1e9;
/** What `x-payment-info` tells directories is what the real 402 asks for. */
function expectPriced(method: string, path: string, accepts: PaymentRequired["accepts"]) {
  const label = `x-payment-info of ${method} ${path}`;
  const info = doc.paths[path]![method.toLowerCase()]!["x-payment-info"];
  expect(info, label).toBeDefined();
  const { price, protocols } = info!;
  // Only a network that standard x402 clients know, such as `solana:…`, may be announced as `x402`.
  expect(protocols.some((protocol) => "x402" in protocol), label).toBe(accepts.some(({ network }) => network.includes(":")));
  for (const { network, amount, asset } of accepts) {
    const named = protocols.find((protocol) => protocol.pq402)?.pq402?.network;
    if (named) expect(network, label).toBe(named);
    if (!price.currency || asset === "USDC") continue;
    expect(price.currency, label).toBe(network === "solana-edgenet-pq" ? "XTS" : "SOL");
    if (price.mode === "fixed") expect(Number(amount), label).toBeCloseTo(sol(price.amount!), 3);
    else expect(Number(amount) >= sol(price.min!) && Number(amount) <= sol(price.max!), label).toBe(true);
  }
}
/** Calls the real handler and checks its status, headers and body against the document. */
async function call(method: string, path: string, init: { body?: unknown; headers?: Record<string, string>; params?: Record<string, string>; query?: string } = {}) {
  const body = init.body === undefined || typeof init.body === "string" ? init.body : JSON.stringify(init.body);
  const headers = { ...(body !== undefined && { "content-type": "application/json" }), ...init.headers };
  // Without parameters, IDs that are well formed and belong to nothing.
  const params = { id: path.startsWith("/checkout/") ? "cs_1111111111111111" : "pl_1111111111111111", attemptId: "qa_1111111111111111", receiptId: "0".repeat(64), ...init.params };
  const url = `https://pq402.com/api/v1${path.replace(/\{(\w+)\}/g, (_, name: string) => params[name as keyof typeof params])}${init.query ?? ""}`;
  const response = await routes[path]![method]!(new Request(url, { method, headers, body }), { params: Promise.resolve(params) });
  const label = `${method} ${path} ${response.status}`;
  const documented = at(`/paths/${path.replaceAll("/", "~1")}/${method.toLowerCase()}/responses/${response.status}`);
  expect(documented.node, `${label} is not documented`).toBeDefined();

  const { headers: docHeaders = {}, content } = documented.node as DocResponse;
  for (const name of Object.keys(docHeaders)) {
    const header = at(`${documented.pointer}/headers/${name}`);
    const { schema, required } = header.node as { schema: Json; required?: boolean };
    const value = response.headers.get(name);
    if (value === null && !required) continue;
    expect(value, `${label} ${name}`).not.toBeNull();
    expectValid(`${header.pointer}/schema`, schema.type === "integer" ? Number(value) : value, `${label} ${name}`);
    if (schema.contentSchema) expectValid(`${header.pointer}/schema/contentSchema`, decodeHeaderJson(value!), `${label} ${name}`);
  }
  for (const name of ["Allow-Origin", "Allow-Methods", "Allow-Headers", "Expose-Headers"]) {
    expect(response.headers.get(`Access-Control-${name}`), `${label} ${name}`).toBeTruthy();
  }

  const raw = await response.text();
  if (!content) expect(raw).toBe("");
  else {
    const type = response.headers.get("content-type")!;
    expect(Object.keys(content), label).toEqual([type.split(";")[0]]);
    const value = type.startsWith("image/") ? raw : (JSON.parse(raw) as unknown);
    expectValid(`${documented.pointer}/content/${type.split(";")[0]!.replaceAll("/", "~1")}/schema`, value, label);
    if (response.status === 402 && "accepts" in (value as Json)) expectPriced(method, path, (value as unknown as PaymentRequired).accepts);
    produced.add(label);
    return { status: response.status, headers: response.headers, body: value as Json };
  }
  produced.add(label);
  return { status: response.status, headers: response.headers, body: null as unknown as Json };
}

const vectors = readVectors<{
  valid: Array<{ name: string; request: FacilitatorRequest }>;
  invalid: Array<{ name: string; request: FacilitatorRequest; reason: string }>;
}>("facilitator.json");
const vector = (name: string) => [...vectors.valid, ...vectors.invalid].find((entry) => entry.name === name)!.request;
/** An example's value, by the pointer of the media type that holds it. */
const example = (pointer: string, name: string) => (at(pointer).node as Media).examples![name]!.value as Json;
const media = (path: string, method: string, status: number) =>
  `${at(`/paths/${path.replaceAll("/", "~1")}/${method}/responses/${status}`).pointer}/content/application~1json`;
const address = base58Encode(wallet(1).address);

describe("the document", () => {
  it("is valid OpenAPI 3.1", async () => {
    const validator = new Validator();
    const result = await validator.validate(parse(text) as Json);
    expect(result.errors ?? []).toEqual([]);
    expect(result.valid).toBe(true);
    expect(validator.version).toBe("3.1");
  });

  it("is what pq402.com serves at /openapi.json", () => {
    // Run `pnpm openapi` after editing the YAML.
    expect(JSON.parse(readFileSync(resolve(root, "apps/web/public/openapi.json"), "utf8"))).toEqual(publicSpec(text));
    expect(JSON.stringify(publicSpec(text))).not.toMatch(/treasury|buyback|reserve\b/i);
  });

  it("has every request body in place, because x402scan's reader refuses a document with a reference there", () => {
    const bodies = Object.values(publicSpec(text).paths as Document["paths"]).flatMap((item) => operations(item).map(([, operation]) => (operation as unknown as { requestBody?: Json }).requestBody)).filter((body) => body !== undefined);
    expect(bodies.length).toBeGreaterThan(3);
    for (const body of bodies) expect(body).toHaveProperty("content");
  });

  it("lists every route and method, and no others", () => {
    const real = Object.entries(routes).flatMap(([path, module]) => METHODS.filter((method) => method in module).map((method) => `${method} ${path}`));
    const documented = Object.entries(doc.paths).flatMap(([path, item]) => operations(item).map(([method]) => `${method.toUpperCase()} ${path}`));
    expect(real.length).toBeGreaterThan(0);
    expect(documented.sort()).toEqual(real.sort());
  });

  it("has examples that match their schemas", () => {
    let count = 0;
    // A YAML alias, such as a request body that three paths share, is one text and one object.
    const seen = new Set<unknown>();
    (function walk(node: unknown, pointer: string): void {
      if (!node || typeof node !== "object") return;
      const { schema, examples } = node as Partial<Media>;
      if (schema && examples) {
        for (const [name, { value }] of Object.entries(examples)) {
          expectValid(`${pointer}/schema`, value, `${pointer} ${name}`);
          if (!seen.has(examples)) count += 1;
        }
        seen.add(examples);
        return;
      }
      for (const [key, value] of Object.entries(node)) walk(value, `${pointer}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`);
    })(closed, "");
    expect(count).toBe(text.match(/\bvalue:(?! \{ (?:type|\$ref):)/g)!.length);
  });

  it("lists the reason codes that PROTOCOL.md explains", () => {
    const protocol = readFileSync(resolve(root, "docs/PROTOCOL.md"), "utf8");
    for (const [heading, name] of [["From verify", "VerifyReason"], ["From settle", "SettleReason"], ["From receipt recovery", "RecoverReason"]] as const) {
      const rows = protocol.split(`\n### ${heading}\n`)[1]!.split("\n## ")[0]!.split("\n### ")[0]!.split("\n").filter((line) => line.startsWith("| `"));
      const codes = rows.flatMap((row) => [...row.split("|")[1]!.matchAll(/`(\w+)`/g)].map((match) => match[1]!));
      expect([...(doc.components.schemas[name]!.enum as string[])].sort()).toEqual(codes.sort());
    }
  });
});

it("lists the session codes that PROTOCOL.md explains", () => {
  const section = readFileSync(resolve(root, "docs/PROTOCOL.md"), "utf8").split("\n### From sessions\n")[1]!.split("\n### ")[0]!;
  const explained = section.split("\n").filter((line) => line.startsWith("| `")).flatMap((row) => [...row.split("|")[1]!.matchAll(/`(\w+)`/g)].map((match) => match[1]!));
  const listed = new Set<string>(["rate_limited"]);
  (function walk(node: unknown): void {
    if (!node || typeof node !== "object") return;
    const { allOf, properties } = node as { allOf?: Array<{ $ref?: string }>; properties?: { error?: { enum?: string[]; const?: string } } };
    if (allOf?.[0]?.$ref?.endsWith("/SessionRefused")) for (const code of properties!.error!.enum ?? [properties!.error!.const!]) listed.add(code);
    Object.values(node).forEach(walk);
  })(doc);
  expect([...listed].sort()).toEqual(explained.sort());
});

it("lists the PQ402 Pay codes that PROTOCOL.md explains", () => {
  const section = readFileSync(resolve(root, "docs/PROTOCOL.md"), "utf8").split("\n### From PQ402 Pay\n")[1]!.split("\n### ")[0]!;
  const explained = new Set([...section.matchAll(/`([a-z]\w+)`/gi)].map((match) => match[1]!));
  const listed = new Set<string>([
    ...(doc.components.schemas.PayInputProblem!.enum as string[]),
    ...(doc.components.schemas.WebhookDeliveryProblem!.enum as Array<string | null>).filter((code) => code !== null),
    ...((doc.components.schemas.PayPaymentProblem!.anyOf as Json[])[1] as { enum: string[] }).enum,
  ]);
  (function walk(node: unknown): void {
    if (!node || typeof node !== "object") return;
    const { allOf, properties } = node as { allOf?: Array<{ $ref?: string }>; properties?: { error?: { enum?: string[]; const?: string } } };
    if (allOf?.[0]?.$ref?.endsWith("/PayRefused")) for (const code of [...(properties!.error!.enum ?? []), properties!.error!.const]) if (code) listed.add(code);
    Object.values(node).forEach(walk);
  })(doc);
  for (const code of doc.components.schemas.VerifyReason!.enum as string[]) listed.delete(code); // Compared with their own table above.
  // The codes `invalid_<field>` are explained together.
  expect([...listed].filter((code) => !explained.has(code) && !code.startsWith("invalid_"))).toEqual([]);
});

describe("answers from the real handlers match the document", () => {
  it("OPTIONS on every route", async () => {
    for (const path of Object.keys(doc.paths)) await call("OPTIONS", path);
    for (const origin of ["https://pq402.com", "http://localhost:3000"]) {
      expect((await call("OPTIONS", "/verify", { headers: { origin } })).headers.get("Access-Control-Allow-Origin")).toBe(origin);
    }
    const other = await call("OPTIONS", "/verify", { headers: { origin: "https://shop.example" } });
    expect(other.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  it("GET /status and /supported", async () => {
    expect((await call("GET", "/status")).body).toMatchObject({ ok: true, replayProtection: { store: "memory", ready: true } });
    await load();
    edgenet.healthy = false;
    expect(await call("GET", "/status")).toMatchObject({ status: 503, body: { ok: false, health: null, slot: null } });
    await call("GET", "/supported");

    await load({ KV_REST_API_URL: "https://store.example", KV_REST_API_TOKEN: "test" });
    expect((await call("GET", "/status")).body).toMatchObject({ replayProtection: { store: "redis", ready: true } });
  });

  it("POST /verify and /settle, for every facilitator vector", async () => {
    for (const { name, request } of vectors.valid) {
      expect((await call("POST", "/verify", { body: request })).status, name).toBe(200);
      expect((await call("POST", "/settle", { body: request })).status, name).toBe(200);
    }
    for (const { name, request, reason } of vectors.invalid) {
      expect(await call("POST", "/verify", { body: request }), name).toMatchObject({ status: 400, body: { invalidReason: reason } });
      expect(await call("POST", "/settle", { body: request }), name).toMatchObject({ status: 400, body: { errorReason: reason } });
    }
    expect(edgenet.sent).toHaveLength(vectors.valid.length);
  });

  it("POST /verify and /settle, for bodies that aren't payments", async () => {
    for (const body of ["{", "null", "[]", "{}", '"text"']) {
      const reason = body === "{" ? "invalid_json" : "invalid_payload";
      expect((await call("POST", "/verify", { body })).body.invalidReason).toBe(reason);
      expect((await call("POST", "/settle", { body })).body.errorReason).toBe(reason);
    }
  });

  it("POST /settle, when the store or Edgenet fails", async () => {
    edgenet.healthy = false;
    expect((await call("POST", "/settle", { body: vector("exact-price") })).body.errorReason).toBe("settlement_failed");
    expect(await call("POST", "/settle", { body: "x".repeat(131_073) })).toMatchObject({ status: 413, body: { errorReason: "body_too_large" } });
    expect(await call("POST", "/verify", { body: "x".repeat(131_073) })).toMatchObject({ status: 413, body: { invalidReason: "body_too_large" } });
    await load({ KV_REST_API_URL: "https://store.example", KV_REST_API_TOKEN: "test" });
    store = () => {
      throw new Error("The store is down");
    };
    expect((await call("POST", "/settle", { body: vector("exact-price") })).body.errorReason).toBe("payment_store_unavailable");
    expect(edgenet.sent).toHaveLength(0);
  });

  it("POST /settle/recover: found, not found, unreadable, malformed, too large and unknown", async () => {
    const body = vector("exact-price");
    expect((await call("POST", "/settle/recover", { body })).body.errorReason).toBe("receipt_not_found");
    const { receipt } = (await call("POST", "/settle", { body })).body;
    expect((await call("POST", "/settle/recover", { body })).body).toMatchObject({ recovered: true, reissued: false, receipt });
    // After a change of the receipt key, asking again can't help.
    const { keys } = (globalThis as unknown as { __pq402Facilitator: Facilitator }).__pq402Facilitator;
    const first = keys.mldsa65;
    keys.mldsa65 = deriveMlDsa65Keypair(fill(9));
    expect(await call("POST", "/settle/recover", { body })).toMatchObject({ status: 410, body: { errorReason: "receipt_unreadable" } });
    keys.mldsa65 = first;
    for (const [text, reason] of [["{", "invalid_json"], ["null", "invalid_payload"], ["[]", "invalid_payload"]]) expect((await call("POST", "/settle/recover", { body: text })).body.errorReason).toBe(reason);
    expect((await call("POST", "/settle/recover", { body: "x".repeat(70_000) })).body.errorReason).toBe("body_too_large");
    // From another visitor, so that all of them stay under the limit.
    const headers = { "x-forwarded-for": "203.0.113.77" };
    for (const { name, request, reason } of vectors.invalid) expect((await call("POST", "/settle/recover", { body: request, headers })).body.errorReason, name).toBe(reason);
    expect(edgenet.sent).toHaveLength(1);

    await load({ KV_REST_API_URL: "https://store.example", KV_REST_API_TOKEN: "test" });
    store = () => {
      throw new Error("The store is down");
    };
    expect(await call("POST", "/settle/recover", { body })).toMatchObject({ status: 503, body: { errorReason: "payment_store_unavailable" } });
  });

  it("GET and POST /demo/protected, unpaid, paid and paid twice", async () => {
    let payment: { paymentPayload: Json } | undefined;
    const client = createPq402Client({
      keys: { agent: wallet(2) },
      fetch: async (_input, init) => {
        if (init?.body) payment = JSON.parse(String(init.body)) as { paymentPayload: Json };
        const answer = await call(init?.method ?? "GET", "/demo/protected", {
          body: init?.body ?? undefined,
          headers: Object.fromEntries(new Headers(init?.headers)),
        });
        return Response.json(answer.body, { status: answer.status });
      },
    });
    expect((await client.fetch("https://pq402.com/api/v1/demo/protected")).status).toBe(200);
    const replayed = await call("POST", "/demo/protected", { body: payment });
    expect(replayed).toMatchObject({ status: 402, body: { error: "transaction_replayed" } });
    const id = replayed.headers.get("X-PQ402-TRANSACTION");
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    // The payment alone is accepted as the body, and so is either header.
    await load();
    expect((await call("POST", "/demo/protected", { body: payment!.paymentPayload })).status).toBe(200);
    for (const name of ["PAYMENT-SIGNATURE", "X-PAYMENT"]) {
      await load();
      expect((await call("GET", "/demo/protected", { headers: { [name]: encodeHeaderJson(payment!.paymentPayload) } })).status).toBe(200);
    }

    await load();
    edgenet.healthy = false;
    const failed = await call("POST", "/demo/protected", { body: payment });
    expect(failed.body.error).toBe("settlement_failed");
    expect(failed.headers.get("X-PQ402-TRANSACTION")).toBe(id);
    const { body, headers } = await call("GET", "/demo/protected");
    expect(headers.has("X-PQ402-TRANSACTION")).toBe(false);
    expect(JSON.stringify(body)).not.toContain("recentBlockhash");
  });

  it("POST /demo/faucet", async () => {
    expect((await call("POST", "/demo/faucet", { body: { address } })).body.lamports).toBe(1_000_000_000);
    const refusals: Array<[unknown, string]> = [
      ["{", "not-json"],
      [{}, "no-address"],
      [{ address, lamports: 0 }, "bad-amount"],
      [{ address, lamports: 1_000_000_000_001 }, "bad-amount"],
      [{ address: "abc" }, "bad-address"],
    ];
    for (const [body, name] of refusals) {
      expect(await call("POST", "/demo/faucet", { body })).toMatchObject({ status: 400, body: example(media("/demo/faucet", "post", 400), name) });
    }
    edgenet.healthy = false;
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await call("POST", "/demo/faucet", { body: { address } })).toMatchObject({ status: 503, body: example(media("/demo/faucet", "post", 503), "unavailable") });
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });

  it("the paid APIs: price, paid answer and refusals", async () => {
    const pay = async (path: string, input: Json = {}, signer = wallet(2)) => {
      const required = (await call("POST", path, { body: input })).body as unknown as PaymentRequired;
      const paymentPayload = await createPaymentPayload({ required, requirements: required.accepts[0]!, keys: { agent: signer } });
      return { paymentPayload, ...input };
    };
    const target = base58Encode(fill(3));
    // Mainnet is down, so nothing is charged and the payment still works later.
    const audit = await pay("/paid/quantum-audit", { address: target });
    expect(await call("POST", "/paid/quantum-audit", { body: audit })).toMatchObject({ status: 503, body: { charged: false } });
    expect((await call("POST", "/paid/solana-snapshot", { body: await pay("/paid/solana-snapshot") })).body.error).toBe("mainnet_unavailable");
    expect((await call("POST", "/paid/txv2-inspect", { body: await pay("/paid/txv2-inspect") })).body.error).toBe("feed_unavailable");
    expect(edgenet.sent).toHaveLength(0);
    const answers: Record<string, unknown> = {
      getAccountInfo: { value: { lamports: 5, owner: "11111111111111111111111111111111", executable: false } },
      getSignaturesForAddress: [{ signature: "5".repeat(88), blockTime: 1_790_000_000 }],
      getTransaction: { transaction: { message: { accountKeys: [target], header: { numRequiredSignatures: 1 } } } },
      getEpochInfo: { absoluteSlot: 9, blockHeight: 8, epoch: 1, slotIndex: 1, slotsInEpoch: 10 },
      getRecentPrioritizationFees: [{ slot: 8, prioritizationFee: 0 }, { slot: 9, prioritizationFee: 7 }],
    };
    mainnet = (method) => answers[method];
    expect((await call("POST", "/paid/quantum-audit", { body: audit })).body.result).toMatchObject({ exposure: { status: "exposed", grade: { letter: "B" } } });
    expect((await call("POST", "/paid/solana-snapshot", { body: await pay("/paid/solana-snapshot") })).status).toBe(200);
    // Another payer: with the same blockhash, an equal payment would be the same transaction.
    const transaction = bytesToBase64(edgenet.sent[0]!);
    expect((await call("POST", "/paid/txv2-inspect", { body: await pay("/paid/txv2-inspect", { transaction }, wallet(4)) })).body.result).toMatchObject({ signatures: { allValid: true, ed25519Signers: 0 } });
    expect(edgenet.sent).toHaveLength(3);

    expect((await call("POST", "/paid/quantum-audit", { body: audit })).body.error).toBe("transaction_replayed");
    expect((await call("POST", "/paid/txv2-inspect", { body: { paymentPayload: audit.paymentPayload } })).body.error).toBe("resource_mismatch");
    for (const [body, status, error] of [
      ["{", 400, "invalid_json"], [{ ...audit, address: undefined }, 400, "address_required"], [{ ...audit, address: "0" }, 400, "invalid_address"],
      [{ ...audit, adress: "x" }, 400, "unknown_field"],
    ] as const) {
      expect(await call("POST", "/paid/quantum-audit", { body })).toMatchObject({ status, body: { error, charged: false } });
    }
    for (const path of ["/paid/quantum-audit", "/paid/txv2-inspect", "/paid/solana-snapshot"]) {
      expect(await call("POST", path, { body: "x".repeat(70_000) })).toMatchObject({ status: 413, body: { error: "body_too_large", charged: false } });
    }
    expect(edgenet.sent).toHaveLength(3);
  });

  it("a URL that is too long, on every route that a paywall answers", async () => {
    const query = `?q=${"a".repeat(2_048)}`;
    for (const path of ["/demo/protected", "/paid/quantum-audit", "/paid/txv2-inspect", "/paid/solana-snapshot"]) {
      for (const method of ["GET", "POST"]) expect(await call(method, path, { query })).toMatchObject({ status: 414, body: { error: "url_too_long" } });
    }
    expect(edgenet.sent).toHaveLength(0);
  });

  it("the paid APIs, with an answer encrypted to an ML-KEM-768 key", async () => {
    const epoch = { absoluteSlot: 9, blockHeight: 8, epoch: 1, slotIndex: 1, slotsInEpoch: 10 };
    mainnet = (method) => (method === "getEpochInfo" ? epoch : [{ slot: 9, prioritizationFee: 7 }]);
    const path = "/paid/solana-snapshot", { publicKey, secretKey } = generateKemKeypair();
    const headers = { "X-PQ402-KEM-Public-Key": bytesToBase64(publicKey) };
    expectValid("/components/parameters/KemPublicKey/schema", headers["X-PQ402-KEM-Public-Key"], "key");
    const required = (await call("GET", path, { headers })).body as unknown as PaymentRequired;
    const paymentPayload = await createPaymentPayload({ required, requirements: required.accepts[0]!, keys: { agent: wallet(2) } });
    for (const paid of ["/paid/quantum-audit", "/paid/txv2-inspect", path]) {
      for (const method of ["GET", "POST"]) {
        const bad = { headers: { "X-PQ402-KEM-Public-Key": "AAAA" }, ...(method === "POST" && { body: { paymentPayload } }) };
        expect(await call(method, paid, bad)).toMatchObject({ status: 400, body: { error: "invalid_kem_public_key", charged: false } });
      }
    }
    expect(edgenet.sent).toHaveLength(0);
    const { body } = await call("POST", path, { headers, body: { paymentPayload } });
    expect(body).not.toHaveProperty("result");
    const receiptId = (body.receipt as SignedDeliveryReceipt).hash;
    const plaintext = await decryptPaidResponse({ secretKey, receiptId, envelope: body.encrypted as EncryptedResponse });
    expectValid("/components/schemas/SolanaSnapshot", JSON.parse(bytesToUtf8(plaintext)), "decrypted result");
  });

  it("sessions: open, call and close, with every kind of refusal", async () => {
    const network = "solana-edgenet-pq", receiptKey = bytesToBase64(deriveMlDsa65Keypair(fill(3)).publicKey);
    const bodies: Record<string, Json> = {};
    /** The SDK's own client, against the real handlers. */
    const hosted = (async (input: string, init: RequestInit) => {
      const path = input.replace("https://pq402.com/api/v1", ""), body = JSON.parse(String(init.body)) as Json;
      bodies[path] = body;
      const pointer = `/paths/${path.replaceAll("/", "~1")}/post/requestBody/content/application~1json/schema`;
      expectValid(pointer, body, `request to ${path}`);
      const answer = await call("POST", path, { body });
      return Response.json(answer.body, { status: answer.status });
    }) as typeof fetch;
    const start = async (payer: number, by: number) => {
      const client = createSessionClient({ wallet: wallet(payer), sessionKey: deriveMlDsa65Keypair(fill(by)), receiptKey, fetch: hosted, retryDelayMs: 0 });
      return { client, ...(await client.open({ cap: 1_000_000 })) };
    };
    const refused = async (path: string, body: unknown, status: number, error: string) =>
      expect(await call("POST", path, { body }), error).toMatchObject({ status, body: { error, charged: status === 503 && error !== "resource_unavailable" ? "unknown" : false } });
    const [OPEN, CALL, CLOSE] = ["/sessions/open", "/sessions/call", "/sessions/close"];

    const { client, session } = await start(2, 51);
    const opened = bodies[OPEN] as { open: SignedSessionOpen; paymentPayload: Json };
    expect((await call("POST", OPEN, { body: opened })).body).toMatchObject({ repeated: true, session: { id: session.id } });
    await client.call("edgenet/slot");
    const first = bodies[CALL]!;
    expect((await call("POST", CALL, { body: first })).body).toMatchObject({ repeated: true, session: { spent: "10000", calls: 1 } });
    await client.call("txv2/size", { signers: 2, otherAccounts: 1, instructions: 1, accountRefs: 2, dataBytes: 12 });
    await client.call("mldsa44/address", { publicKey: bytesToBase64(wallet(2).publicKey) }, { encrypt: true });

    const key = deriveMlDsa65Keypair(fill(51)), endpoint = "edgenet/slot", ids = { network, sessionId: session.id, facilitator: session.facilitator } as const;
    const voucher = (change: Partial<SessionVoucherFields> = {}, by = key) => ({ endpoint, voucher: signSessionVoucher({ ...ids, nonce: 4, amount: "50000", endpoint, requestHash: sessionRequestHash(endpoint), ...change }, by) });
    const good = voucher(), stranger = deriveMlDsa65Keypair(fill(52));
    for (const [body, status, error] of [
      ["{", 400, "invalid_json"], [{ ...good, more: 1 }, 400, "invalid_request"], [{ ...good, endpoint: "x" }, 400, "unknown_endpoint"], [{ ...good, input: { x: 1 } }, 400, "invalid_input"], [{ endpoint }, 400, "invalid_voucher"], [{ ...good, kemPublicKey: "AAAA" }, 400, "invalid_kem_public_key"],
      [voucher({}, stranger), 403, "invalid_signature"], [voucher({ requestHash: "0".repeat(64) }), 403, "request_mismatch"], [voucher({ endpoint: "txv2/size" }), 403, "endpoint_mismatch"], [voucher({ network: "local-sim" }), 403, "network_mismatch"], [voucher({ facilitator: address === session.facilitator ? session.payer : address }), 403, "facilitator_mismatch"], [voucher({ amount: "1000001" }), 403, "cap_exceeded"],
      [voucher({ sessionId: "0".repeat(64) }), 404, "session_not_found"],
      [first, 409, "voucher_replayed"], [voucher({ nonce: 3 }), 409, "nonce_not_increasing"], [voucher({ amount: "40000" }), 409, "amount_not_increasing"], [voucher({ amount: "50001" }), 409, "amount_mismatch"],
      ["x".repeat(17_000), 413, "body_too_large"],
    ] as const) await refused(CALL, body, status, error);

    const closing = (change = {}, by = key) => ({ close: signSessionClose({ ...ids, ...change }, by) });
    for (const [body, status, error] of [
      ["{", 400, "invalid_json"], [{ x: 1 }, 400, "invalid_request"], [{}, 400, "invalid_close"], [closing({}, stranger), 403, "invalid_signature"], [closing({ network: "local-sim" }), 403, "network_mismatch"],
      [closing({ sessionId: "0".repeat(64) }), 404, "session_not_found"], ["x".repeat(17_000), 413, "body_too_large"],
    ] as const) await refused(CLOSE, body, status, error);
    edgenet.rentMinimum = 2_000_000_000;
    expect((await call("POST", CLOSE, { body: closing() })).body).toMatchObject({ error: "refund_blocked", session: { status: "closing" }, missingLamports: "999040000" });
    edgenet.healthy = false;
    await refused(CLOSE, closing(), 503, "refund_pending");
    Object.assign(edgenet, { healthy: true, rentMinimum: 890_880 });
    expect(await client.close()).toMatchObject({ refunded: "960000", statement: { fields: { calls: 3, spent: "40000" } } });
    expect(await client.close()).toMatchObject({ refunded: "960000" });
    expect(edgenet.sent).toHaveLength(2);
    await refused(CALL, good, 410, "session_closed");

    // The deposit is already used, whoever signs for it.
    const { open, paymentPayload } = opened;
    const signed = (change: Partial<SignedSessionOpen["fields"]>, by = stranger) => ({ open: signSessionOpen({ ...open.fields, ...change }, by), paymentPayload });
    for (const [body, status, error] of [
      ["{", 400, "invalid_json"], [{ more: 1 }, 400, "invalid_request"], [{ cap: "1" }, 400, "invalid_cap"], [{ open }, 400, "invalid_payment"], [{ paymentPayload }, 400, "invalid_open"],
      [{ open, paymentPayload: { ...paymentPayload, payload: { ...(paymentPayload.payload as Json), transaction: "AAAA" } } }, 402, "invalid_deposit"],
      [signed({ depositTransaction: "0".repeat(64) }), 403, "deposit_mismatch"], [signed({ network: "local-sim" }), 403, "network_mismatch"], [signed({}), 409, "deposit_already_used"],
      ["x".repeat(70_000), 413, "body_too_large"],
    ] as const) await refused(OPEN, body, status, error);
    edgenet.healthy = false;
    await refused(OPEN, signed({}, deriveMlDsa65Keypair(fill(53))), 409, "deposit_already_used");

    // Nothing is charged when the lookup fails. Without the store, nobody can tell.
    await load();
    const next = await start(4, 54);
    edgenet.healthy = false;
    await expect(next.client.call("edgenet/slot")).rejects.toMatchObject({ code: "resource_unavailable" });
    await load({ KV_REST_API_URL: "https://store.example", KV_REST_API_TOKEN: "t" });
    store = () => { throw new Error("The store is down"); };
    await refused(OPEN, bodies[OPEN], 503, "session_store_unavailable");
    await refused(CALL, good, 503, "session_store_unavailable");
    await refused(CLOSE, closing(), 503, "session_store_unavailable");
  });

  it("POST /mcp: the transport, terms and every kind of refusal", async () => {
    const path = "/mcp", version = "2026-07-28";
    const _meta = { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {} };
    const send = async (rpc: string, params: Json = {}, headers: Record<string, string> = {}) =>
      call("POST", path, { body: { jsonrpc: "2.0", id: 1, method: rpc, params: { ...params, _meta } }, headers: { "MCP-Protocol-Version": version, "Mcp-Method": rpc, ...(typeof params.name === "string" && { "Mcp-Name": params.name }), ...headers } });
    const { tools } = (await send("tools/list")).body.result as { tools: { name: string }[] };
    expect(tools).toHaveLength(3);
    const unpaid = (await send("tools/call", { name: tools[0]!.name })).body.result as { isError: boolean; structuredContent: PaymentRequired };
    expect(unpaid).toMatchObject({ isError: true, structuredContent: { accepts: [{ amount: "1000000" }] } });
    expectValid("/components/schemas/PaymentRequirements", unpaid.structuredContent.accepts[0], "terms of a tool");
    expect((await send("tools/call", { name: "x" })).body.error).toMatchObject({ code: -32602 });
    expect((await call("POST", path, { body: { jsonrpc: "2.0", method: "notifications/initialized" }, headers: { "MCP-Protocol-Version": "2025-11-25" } })).status).toBe(202);
    for (const [status, answer] of [
      [400, await send("tools/list", {}, { "Mcp-Method": "x" })], [403, await send("tools/list", {}, { origin: "https://other.example" })], [404, await send("x")], [406, await send("tools/list", {}, { accept: "text/html" })],
      [413, await call("POST", path, { body: "x".repeat(17_000) })], [415, await send("tools/list", {}, { "content-type": "text/plain" })], [405, await call("GET", path)], [405, await call("DELETE", path)],
    ] as const) expect(answer.status).toBe(status);
    await load({ PQ402_MLDSA44_SEED: "x" });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await send("tools/call", { name: tools[0]!.name })).status).toBe(503);
    log.mockRestore();
  });

  it("POST /mcp/check: the free checks and every kind of refusal", async () => {
    const path = "/mcp/check", version = "2026-07-28";
    const _meta = { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {} };
    const send = async (rpc: string, params: Json = {}, headers: Record<string, string> = {}) =>
      call("POST", path, { body: { jsonrpc: "2.0", id: 1, method: rpc, params: { ...params, _meta } }, headers: { "MCP-Protocol-Version": version, "Mcp-Method": rpc, ...(typeof params.name === "string" && { "Mcp-Name": params.name }), ...headers } });
    const { tools } = (await send("tools/list")).body.result as { tools: { name: string }[] };
    expect(tools.map(({ name }) => name)).toEqual(["check_wallet", "check_receipt"]);
    // Mainnet is down here, so the address alone decides.
    const checked = (await send("tools/call", { name: "check_wallet", arguments: { address } })).body.result as { isError: boolean; structuredContent: Json };
    expect(checked.isError).toBe(false);
    expectValid("/components/schemas/Exposure", checked.structuredContent, "check_wallet");
    expect((await send("tools/call", { name: "x" })).body.error).toMatchObject({ code: -32602 });
    expect((await call("POST", path, { body: { jsonrpc: "2.0", method: "notifications/initialized" }, headers: { "MCP-Protocol-Version": "2025-11-25" } })).status).toBe(202);
    for (const [status, answer] of [
      [400, await send("tools/list", {}, { "Mcp-Method": "x" })], [200, await send("tools/list", {}, { origin: "https://other.example" })], [404, await send("x")], [406, await send("tools/list", {}, { accept: "text/html" })],
      [413, await call("POST", path, { body: "x".repeat(66_000) })], [415, await send("tools/list", {}, { "content-type": "text/plain" })], [405, await call("GET", path)], [405, await call("DELETE", path)],
    ] as const) expect(answer.status).toBe(status);
  });

  it("POST /agent-policy/execute: price, settled, refused and malformed", async () => {
    const path = "/agent-policy/execute", endpoint = "edgenet/epoch";
    const certificate = issueCertificate(wallet(2), { maxPerRequest: 5_000_000, sessionCap: 10_000_000, lifetimeMs: 3_600_000, scope: [endpoint] });
    const order = async (amount: string) => {
      const required = (await call("POST", path, { body: { endpoint, amount } })).body as unknown as PaymentRequired;
      return { endpoint, amount, certificate, paymentPayload: await createPaymentPayload({ required, requirements: required.accepts[0]!, keys: { agent: wallet(2) } }) };
    };
    const within = await order("2000000");
    expectValid("/components/schemas/AgentPolicyRequest", within, "request");
    expect((await call("POST", path, { body: within })).body.session).toEqual({ cap: "10000000", spent: "2000000", remaining: "8000000" });
    expect((await call("POST", path, { body: within })).body.error).toBe("payment_already_used");
    const over = await order("6000000");
    expect(await call("POST", path, { body: over })).toMatchObject({ status: 403, body: { error: "over_max_per_request" } });
    // The open route won't settle what the policy refused.
    const direct = { x402Version: 2, paymentPayload: over.paymentPayload, paymentRequirements: over.paymentPayload.accepted };
    expect((await call("POST", "/settle", { body: direct })).body.errorReason).toBe("transaction_replayed");
    expect(edgenet.sent).toHaveLength(1);

    for (const [body, status, error] of [
      ["{", 400, "invalid_json"], [{ endpoint: "x", amount: "1" }, 400, "unknown_endpoint"], [{ endpoint, amount: "0" }, 400, "invalid_amount"], ["x".repeat(70_000), 413, "body_too_large"],
    ] as const) {
      expect(await call("POST", path, { body })).toMatchObject({ status, body: { error } });
    }
    const third = await order("3000000");
    edgenet.healthy = false;
    expect(await call("POST", path, { body: third })).toMatchObject({ status: 503, body: { error: "resource_unavailable" } });
  });

  it("GET and POST /agent/chat", async () => {
    const path = "/agent/chat", headers = { origin: "https://pq402.com" };
    const chat = (body: unknown) => call("POST", path, { body, headers });
    expect((await call("GET", path)).body).toEqual({ available: false, usedUp: false });
    expect(await chat({ text: "Hi" })).toMatchObject({ status: 503, body: { error: "chat_unavailable" } });

    await load({ ANTHROPIC_API_KEY: "test" });
    expect((await call("GET", path)).body).toEqual({ available: true, usedUp: false });
    expect(await chat({ text: "Hi" })).toMatchObject({ status: 503, body: { error: "service_unavailable" } });
    const answer = (content: Json[], stop_reason: string) => () =>
      Response.json({ id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", content, stop_reason, stop_sequence: null, usage: { input_tokens: 900, output_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } });
    claude = answer([{ type: "tool_use", id: "toolu_1", name: "check_wallet", input: { address } }], "tool_use");
    const asked = await chat({ text: "Is this wallet exposed?" });
    expect(asked.body).toMatchObject({ text: "", calls: [{ id: "toolu_1", name: "check_wallet", input: { address } }], messagesLeft: 7 });
    const { conversation } = asked.body;
    claude = answer([{ type: "text", text: "Its key is on Mainnet." }], "end_turn");
    const results = [{ id: "toolu_1", status: "paid", lamports: 2_000_000, transaction: "ab".repeat(32), data: { status: "exposed" } }];
    expect((await chat({ conversation, results })).body).toMatchObject({ text: "Its key is on Mainnet.", calls: [], messagesLeft: 7 });
    expect((await chat({ conversation, results })).body.error).toBe("invalid_request");

    claude = answer([], "refusal");
    expect(await chat({ conversation, text: "No" })).toMatchObject({ status: 422, body: { error: "model_refused" } });
    claude = answer([{ type: "text", text: "Yes." }], "end_turn");
    for (let i = 0; i < 7; i += 1) expect((await chat({ conversation, text: "And?" })).status).toBe(200);
    expect(await chat({ conversation, text: "And?" })).toMatchObject({ status: 409, body: { error: "conversation_over" } });
    expect(await chat({ conversation: "0".repeat(32), text: "Hi" })).toMatchObject({ status: 404, body: { error: "conversation_not_found" } });
    expect(await chat("{")).toMatchObject({ status: 400, body: { error: "invalid_json" } });
    expect(await chat("x".repeat(100_000))).toMatchObject({ status: 413, body: { error: "body_too_large" } });
    expect((await call("POST", path, { body: { text: "Hi" }, headers: { origin: "https://shop.example" } })).body.error).toBe("invalid_request");

    await load({ ANTHROPIC_API_KEY: "test", PQ402_AGENT_DAILY_USD: "0.0001" });
    expect(await chat({ text: "Hi" })).toMatchObject({ status: 429, body: { error: "daily_limit" } });
  });

  it("POST /check", async () => {
    const onCurve = base58Encode(fill(1));
    const signature = "5".repeat(88);
    const answers: Record<string, unknown> = {
      getAccountInfo: { value: { lamports: 5, owner: "11111111111111111111111111111111", executable: false } },
      getSignaturesForAddress: [{ signature }],
      getTransaction: { transaction: { message: { accountKeys: [onCurve], header: { numRequiredSignatures: 1 } } } },
    };
    mainnet = (method) => answers[method];
    expect((await call("POST", "/check", { body: { address: onCurve, history: false } })).body).toMatchObject({ verdict: "exposed", chain: { history: null } });
    const history = { transactions: 1, capped: false, signed: true, read: 1 };
    expect((await call("POST", "/check", { body: { address: onCurve } })).body).toMatchObject({ chain: { kind: "wallet", history } });
    // Kept from the last request.
    expect((await call("POST", "/check", { body: { address: onCurve, history: false } })).body).toMatchObject({ chain: { history } });

    answers.getAccountInfo = { value: null };
    answers.getSignaturesForAddress = [];
    expect((await call("POST", "/check", { body: { address: base58Encode(fill(3)) } })).body.chain).toMatchObject({ kind: "none", lamports: 0 });
    for (const [body, error] of [["{", "invalid_json"], ["null", "invalid_address"], [{ address: "0" }, "invalid_address"]] as const) {
      expect((await call("POST", "/check", { body })).body).toEqual({ error });
    }
  });

  it("POST /check/batch", async () => {
    const [used, empty] = [base58Encode(fill(1)), base58Encode(fill(3))];
    const account = { lamports: 5, owner: "11111111111111111111111111111111", executable: false, data: ["", "base64"], space: 0 };
    mainnet = (method) => (method === "getMultipleAccounts" ? { value: [account, null] } : []);
    const { body } = await call("POST", "/check/batch", { body: { addresses: [used, empty, used] } });
    expect(body).toMatchObject({ results: [{ address: used, lamports: 5 }, { address: empty, kind: "none" }], duplicates: [{ position: 3, sameAs: 1 }], totals: { addresses: 2, complete: true } });
    mainnet = () => { throw new Error("Mainnet is down"); };
    expect((await call("POST", "/check/batch", { body: { addresses: [used] } })).body).toMatchObject({ results: [{ lamports: null }], totals: { unread: 1, complete: false } });
    for (const [sent, status, answer] of [
      ["{", 400, { error: "invalid_json" }], [{}, 400, { error: "addresses_required" }], [{ addresses: [used, "0"] }, 400, { error: "invalid_addresses", positions: [2] }],
      [{ addresses: Array(26).fill(used) }, 400, { error: "too_many_addresses", max: 25, received: 26 }], ["x".repeat(17_000), 413, { error: "body_too_large" }],
    ] as const) expect(await call("POST", "/check/batch", { body: sent })).toMatchObject({ status, body: answer });
    // 25 addresses count as four checks, and a visitor has 20 a minute.
    await load();
    const full = { addresses: Array.from({ length: 25 }, (_, i) => base58Encode(fill(i + 1))) };
    for (let i = 0; i < 5; i += 1) expect((await call("POST", "/check/batch", { body: full })).status).toBe(200);
    expect((await call("POST", "/check/batch", { body: full })).status).toBe(429);
    expect((await call("POST", "/check", { body: { address: used } })).status).toBe(429);
  });

  it("POST /readiness/scan and GET /readiness/badge", async () => {
    const sha = "ab".repeat(20);
    const pkt = (line: string) => (line.length + 4).toString(16).padStart(4, "0") + line;
    /** One entry of a tar archive. */
    const entry = (name: string, content: string, type = "0") => {
      const header = Buffer.alloc(512);
      header.write(name, 0);
      header.write("0000644\0" + "0000000\0".repeat(2) + Buffer.byteLength(content).toString(8).padStart(11, "0") + "\0" + "00000000000\0" + " ".repeat(8) + type, 100);
      header.write("ustar\0" + "00", 257);
      const sum = header.reduce((total, byte) => total + byte, 0);
      header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
      const body = Buffer.alloc(Math.ceil(Buffer.byteLength(content) / 512) * 512);
      body.write(content);
      return Buffer.concat([header, body]);
    };
    const serve = (files: Record<string, string>) => {
      const comment = `52 comment=${sha}\n`;
      const tar = gzipSync(Buffer.concat([entry("pax_global_header", comment, "g"), entry(`app-${sha}/`, "", "5"), ...Object.entries(files).map(([name, content]) => entry(`app-${sha}/${name}`, content)), Buffer.alloc(1_024)]));
      github = ({ host }) =>
        host === "github.com"
          ? new Response(`${pkt("# service=git-upload-pack\n")}0000${pkt(`${sha} HEAD\0symref=HEAD:refs/heads/main agent=git/2\n`)}${pkt(`${sha} refs/heads/main\n`)}0000`, { headers: { "content-type": "application/x-git-upload-pack-advertisement" } })
          : new Response(new Uint8Array(tar), { headers: { "content-type": "application/x-gzip" } });
    };
    const scan = (body: unknown) => call("POST", "/readiness/scan", { body });
    const badge = (query: string) => call("GET", "/readiness/badge", { query });

    serve({ "package.json": '{"dependencies":{"@x402/svm":"^2.0.0","@solana/web3.js":"^1.98.0"}}', "src/send.ts": 'import { PACKET_DATA_SIZE } from "@solana/web3.js";\nexport const MAX_TX_SIZE = 1232;\n' });
    const { body } = await scan({ repo: "https://github.com/example/app" });
    expect(body).toMatchObject({ repo: "example/app", commitSha: sha, summary: { complete: true, filesScanned: 2 } });
    expect((body.findings as unknown[]).length).toBeGreaterThan(0);
    expect(body.score).toBeLessThan(100);
    expect((await badge("?repo=example/app")).status).toBe(200);
    expect(String((await badge("?repo=nobody/never-scanned")).body)).toContain("not scanned");

    for (const [sent, status, error] of [
      ["{", 400, "invalid_json"], [{ repo: "https://169.254.169.254/latest" }, 400, "invalid_repo"], [{}, 400, "invalid_repo"], ["x".repeat(2_000), 413, "body_too_large"],
    ] as const) expect(await scan(sent)).toMatchObject({ status, body: { ok: false, error } });
    expect((await badge("?repo=http://localhost/a")).body).toMatchObject({ error: "invalid_repo" });
    serve({ "README.md": "nothing to read" });
    expect(await scan({ repo: "example/empty" })).toMatchObject({ status: 422, body: { error: "nothing_to_scan" } });
    github = () => new Response("Not found", { status: 404 });
    expect(await scan({ repo: "example/missing" })).toMatchObject({ status: 404, body: { error: "repo_not_found" } });
    github = () => { throw new Error("GitHub is down"); };
    expect(await scan({ repo: "example/down" })).toMatchObject({ status: 502, body: { error: "github_unavailable" } });
  });

  it("GET /treasury and /buybacks, before and after wallets are published", async () => {
    for (const path of ["/treasury", "/buybacks"]) expect((await call("GET", path)).body).toEqual({ status: "not_set" });

    const reserve = base58Encode(fill(21));
    const mint = base58Encode(fill(22));
    const env = { NEXT_PUBLIC_PQ402_TREASURY: reserve, NEXT_PUBLIC_PQ402_RESERVE: reserve, NEXT_PUBLIC_PQ402_CA: mint };
    await load(env);
    for (const path of ["/treasury", "/buybacks"]) expect((await call("GET", path)).status).toBe(503);

    await load(env);
    const balance = (amount: string) => [{ mint, owner: reserve, uiTokenAmount: { amount } }];
    const answers: Record<string, unknown> = {
      getBalance: { value: 7 },
      getTokenSupply: { value: { decimals: 6 } },
      getSignaturesForAddress: [{ signature: "5".repeat(88), slot: 1, err: null }],
      // Buys 500 tokens for 1 SOL and burns 200 of them.
      getTransaction: {
        meta: { fee: 5000, preBalances: [3e9], postBalances: [2e9 - 5000], preTokenBalances: balance("0"), postTokenBalances: balance("300") },
        transaction: {
          message: { accountKeys: [{ pubkey: reserve }], instructions: [{ parsed: { type: "burn", info: { mint, authority: reserve, amount: "200" } } }] },
        },
      },
    };
    mainnet = (method) => answers[method];
    expect((await call("GET", "/treasury")).body).toMatchObject({ status: "ok", wallets: [{ name: "treasury", lamports: 7 }, { name: "reserve", lamports: 7 }] });
    const { body } = await call("GET", "/buybacks");
    expect(body).toMatchObject({ complete: true, bought: "500", burned: "200" });
    expect((body.events as Json[]).map((event) => event.kind)).toEqual(["burned", "bought"]);
  });

  it("GET /feed, with a payment on each network and without a store", async () => {
    expect((await call("GET", "/feed")).body).toEqual({ ok: true, available: false, count: 0, items: [] });
    await load({ KV_REST_API_URL: "https://store.example", KV_REST_API_TOKEN: "t" });
    const list: string[] = [];
    store = ([name, , value]) => (name === "LPUSH" ? list.unshift(value!) : name === "LRANGE" ? list : name === "EVAL" ? 1 : "OK");
    expect((await call("GET", "/feed")).body).toEqual(example(media("/feed", "get", 200), "empty"));
    const { body } = await call("POST", "/settle", { body: vector("exact-price") });
    list.unshift(JSON.stringify({ id: "5".repeat(87), mode: "solana-mainnet-bridge", bytes: null, asset: "USDC", settledAt: "2026-12-24T00:00:00.000Z" }));
    const feed = (await call("GET", "/feed")).body;
    expect(feed).toMatchObject({ count: 2, items: [{ bytes: null }, { id: body.transaction, bytes: edgenet.sent[0]!.length }] });
  });

  it("GET /discovery/resources lists each paid resource on the terms that its 402 answer asks for", async () => {
    const list = async (query = "") => {
      const response = await routes["/discovery/resources"]!.GET!(new Request(`https://pq402.com/api/v1/discovery/resources${query}`), { params: Promise.resolve({}) });
      return (await response.json()) as { items: Array<{ resource: string; accepts: Json[] }>; pagination: Json };
    };
    const { body } = await call("GET", "/discovery/resources");
    expect(body).toMatchObject({ pagination: { limit: 20, offset: 0, total: 4 }, facilitator: { kinds: (await call("GET", "/supported")).body.kinds } });
    const { items } = await list();
    for (const [i, path] of ["/demo/protected", "/paid/quantum-audit", "/paid/txv2-inspect", "/paid/solana-snapshot"].entries()) {
      const unpaid = (await call("GET", path)).body as { resource: { url: string }; accepts: Json[] };
      expect(items[i]!.resource).toBe(unpaid.resource.url);
      expect(unpaid.accepts[0]).toMatchObject(items[i]!.accepts[0]!);
    }

    const payTo = items[0]!.accepts[0]!.payTo as string;
    for (const query of ["type=http", `payTo=${payTo}`, "scheme=exact", "network=solana-edgenet-pq", "extensions=pq402"]) expect((await list(`?${query}`)).items, query).toHaveLength(4);
    for (const query of ["type=mcp", "payTo=x", "scheme=upto", "network=solana-mainnet-bridge", "extensions=bazaar"]) {
      expect(await list(`?${query}`), query).toMatchObject({ items: [], pagination: { total: 0 } });
    }
    expect(await list("?limit=500&offset=4")).toMatchObject({ items: [], pagination: { limit: 100, offset: 4, total: 4 } });
    expect((await list("?limit=0&offset=-1")).pagination).toEqual({ limit: 1, offset: 0, total: 4 });
  });

  it("the documented rate limits are the real ones", async () => {
    const limited = Object.entries(doc.paths).flatMap(([path, item]) =>
      operations(item).flatMap(([method, operation]) => {
        const limit = operation["x-rate-limit"];
        expect("429" in operation.responses, `${method} ${path}`).toBe(limit !== undefined);
        return limit ? [{ path, method: method.toUpperCase(), limit }] : [];
      }),
    );
    for (const { path, method, limit } of limited) {
      await load();
      const send = () => call(method, path, method === "POST" ? { body: "{" } : {});
      for (let i = 0; i < limit.requests; i += 1) expect((await send()).status).not.toBe(429);
      const { status, headers, body } = await send();
      expect(status, `${method} ${path}`).toBe(429);
      const wait = Number(headers.get("Retry-After"));
      // JSON-RPC has a place of its own for details.
      expect(path.startsWith("/mcp") ? (body.error as { data: Json }).data.retryAfterSeconds : body.retryAfterSeconds).toBe(wait);
      // The window started with the first request, a moment ago.
      expect(wait).toBeGreaterThan(limit.windowSeconds - 20);
      expect(wait).toBeLessThanOrEqual(limit.windowSeconds);
    }
    expect(limited).toHaveLength(46);

    // /check also has a limit that all visitors share.
    await load();
    const check = (visitor: number) =>
      call("POST", "/check", { body: { address, history: false }, headers: { "x-forwarded-for": `203.0.113.${visitor}` } });
    for (let i = 0; i < 120; i += 1) expect((await check(i)).status).toBe(200);
    expect((await check(120)).status).toBe(429);
  });

  it("POST /demo/faucet with the body null", async () => {
    expect((await call("POST", "/demo/faucet", { body: "null" })).status).toBe(400);
  });

  it("POST /verify with a Bridge Mode payment that has no authorization", async () => {
    const request = structuredClone(vector("bridge-authorization-is-not-a-payment"));
    delete (request.paymentPayload.payload as { authorization?: unknown }).authorization;
    await call("POST", "/verify", { body: request });
  });

  it("checks a real Bridge Mode payment, from a shop that uses the hosted API", async () => {
    const env = { KV_REST_API_URL: "https://store.example", KV_REST_API_TOKEN: "t", PQ402_MAINNET_RPC_URL: "https://mainnet.test/?api-key=secret" };
    await load(env);
    const claimed = new Set<string>();
    store = ([, key]) => (claimed.has(key!) ? null : claimed.add(key!) && "OK");
    const buyer = mainnetWalletFromSecretKey(fill(41));
    const seller = mainnetWalletFromSecretKey(fill(42)).address;
    bridge.sol.set(buyer.address, 1_000_000_000n);
    bridge.usdc.set(buyer.address, 5_000_000n).set(seller, 0n);

    const requests: Array<{ path: string; body: unknown }> = [];
    const hosted = async (input: string, init?: RequestInit) => {
      const path = input.replace("https://pq402.com/api/v1", "");
      if (init?.body) requests.push({ path, body: JSON.parse(String(init.body)) });
      const { status, body } = await call(init?.method ?? "GET", path, { body: init?.body as string | undefined });
      expect(JSON.stringify(body)).not.toMatch(/api-key|mainnet\.test/);
      return Response.json(body, { status });
    };
    const shop = nextPaywall(async () => Response.json({ report: true }), {
      networks: ["solana-mainnet-bridge"], payTo: seller, priceLamports: 5_000, priceUsdc: 250_000,
      facilitatorUrl: "https://pq402.com/api/v1", fetch: hosted as typeof fetch,
    });
    const web = (async (input: string, init?: RequestInit) =>
      input.startsWith("https://pq402.com") ? hosted(input, init) : shop(new Request(input, init))) as typeof fetch;
    const pay = (limits: { maxLamports?: bigint; maxUsdc?: bigint }) =>
      bridgeFetch("https://shop.example/report", undefined, {
        wallet: buyer, authorizationKey: deriveMlDsa65Keypair(fill(43)), fetch: web, ...limits,
        rpc: new MainnetRpc({ url: "https://mainnet.test/", fetch: bridge.fetch, pollMs: 1 }),
      });
    for (const limits of [{ maxLamports: 5_000n }, { maxUsdc: 250_000n }]) {
      const { response, receipt, receiptProblem } = await pay(limits);
      expect(response.status).toBe(200);
      expect(receiptProblem).toBeNull();
      expectValid("/components/schemas/Receipt", receipt, "receipt");
    }
    expect((await call("GET", "/supported")).body.kinds).toHaveLength(2);
    // Sent straight to the API again, the same payment is refused.
    const again = requests.filter((item) => item.path === "/settle").at(-1)!;
    expect((await call("POST", "/settle", { body: again.body })).body.errorReason).toBe("transaction_replayed");

    // All callers together can't use up the Mainnet allowance.
    let last = 200;
    for (let i = 0; i < 125; i += 1) last = (await call("POST", "/verify", { body: again.body, headers: { "x-forwarded-for": `203.0.113.${i}` } })).status;
    expect(last).toBe(429);
    // Without a shared store, or without an RPC server, Bridge Mode is off.
    for (const missing of [{ KV_REST_API_URL: "" }, { PQ402_MAINNET_RPC_URL: "" }]) {
      await load({ ...env, ...missing });
      expect((await call("GET", "/status")).body.modes).toEqual(["solana-edgenet-pq"]);
      expect((await call("POST", "/verify", { body: again.body })).body.invalidReason).toBe("bridge_transfer_unconfirmed");
    }
  });

  describe("PQ402 Pay", () => {
    const shopWallet = mainnetWalletFromSecretKey(fill(52)).address;
    const partner = mainnetWalletFromSecretKey(fill(53)).address;
    const buyer = mainnetWalletFromSecretKey(fill(51));
    const redisEnv = { KV_REST_API_URL: "https://store.example", KV_REST_API_TOKEN: "t" };
    const mainnetEnv = { ...redisEnv, PQ402_MAINNET_RPC_URL: "https://mainnet.test/?api-key=secret" };
    const input = (change: object = {}) => ({
      mode: "product", merchantName: "Example Shop", title: "Report", network: "solana-edgenet-pq", asset: "SOL", payTo: shopWallet,
      lineItems: [{ description: "Report, PDF", quantity: 2, unitAmount: "1000000" }], ...change,
    });
    const onMainnet = { network: "solana-mainnet-bridge", asset: "USDC" };
    const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
    const unknownToken = bearer(`pqm_${"a".repeat(43)}`);
    const big = { body: `{"x":"${"a".repeat(70_000)}"}` };

    /** Redis and Mainnet, both in memory. */
    async function loadMainnet() {
      await load(mainnetEnv);
      const { COMMIT_SCRIPT, COUNT_SCRIPT } = await import("../apps/web/src/lib/pay-store.js");
      const redis = fakeRedis({ commit: COMMIT_SCRIPT, count: COUNT_SCRIPT });
      store = redis.run;
      bridge.sol.set(buyer.address, 1_000_000_000n);
      bridge.usdc.set(buyer.address, 50_000_000n).set(shopWallet, 0n).set(partner, 0n);
      return redis;
    }
    const storeDown = () => { store = () => { throw new Error("The store is down"); }; };
    async function create(kind: "links" | "sessions", change: object = {}, headers: Record<string, string> = {}) {
      const { status, body } = await call("POST", kind === "links" ? "/pay/links" : "/checkout/sessions", { body: input(change), headers });
      expect(status, JSON.stringify(body)).toBe(201);
      return { id: ((body.link ?? body.session) as { id: string }).id, token: body.merchantToken as string };
    }
    /** What the SDK's own calls get, from the real routes and checked against the document. */
    const hosted = (seen: Json[] = []) => (async (url: string, init?: RequestInit) => {
      const [, path] = url.split("/api/v1") as [string, string];
      const id = /(?:pl|cs)_\w{16}/.exec(path)?.[0];
      if (init?.body) seen.push(JSON.parse(String(init.body)) as Json);
      const { status, body, headers } = await call(init?.method ?? "GET", id ? path.replace(id, "{id}") : path, {
        body: init?.body as string | undefined, headers: Object.fromEntries(new Headers(init?.headers)), ...(id && { params: { id } }),
      });
      return Response.json(body, { status, headers });
    }) as typeof fetch;
    const mainnetKeys = { wallet: buyer, authorizationKey: deriveMlDsa65Keypair(fill(54)), maxUsdc: 50_000_000n };
    const pay = (id: string, options: PayCheckoutOptions = {}, seen: Json[] = []) => payCheckout(id, { fetch: hosted(seen), signer: wallet(2), ...options });
    const reason = (promise: Promise<unknown>) => promise.then(() => "no error", (error: unknown) => (error as CheckoutError).code);

    it("the agent's tools for real money, on Mainnet", async () => {
      const paths = ["/paid/mainnet/quantum-audit", "/paid/mainnet/solana-snapshot"] as const;
      await loadMainnet();
      for (const path of paths) {
        const query = path.endsWith("audit") ? `?address=${partner}` : "";
        expect((await call("GET", path, { query: "?status" })).body).toEqual({ available: false });
        for (const method of ["GET", "POST"]) expect(await call(method, path, { query })).toMatchObject({ status: 503, body: { error: "mainnet_payments_unavailable", charged: false } });
      }

      const redis = await loadMainnet();
      vi.stubEnv("PQ402_AGENT_PAY_TO", shopWallet);
      mainnet = (method) => (method === "getEpochInfo" ? { absoluteSlot: 9, blockHeight: 8, epoch: 1, slotIndex: 1, slotsInEpoch: 10 } : method === "getRecentPrioritizationFees" ? [{ slot: 9, prioritizationFee: 7 }] : method === "getAccountInfo" ? { value: null } : []);
      bridge.sol.set(shopWallet, 1_000_000n);
      expect((await call("GET", paths[0], { query: "?status" })).body).toEqual({ available: true, assets: ["SOL", "USDC"] });
      for (const [path, limits] of [[paths[0], { maxUsdc: 20_000n }], [paths[1], { maxUsdc: 0n, maxLamports: 100_000n }]] as const) {
        const query = path === paths[0] ? `?address=${partner}` : "";
        const seen: Json[] = [];
        const web = (async (url: string, init?: RequestInit) => {
          if (init?.body) seen.push(JSON.parse(String(init.body)) as Json);
          const { status, body, headers } = await call(init?.method ?? "GET", url.split("/api/v1")[1]!.split("?")[0]!, { body: init?.body as string | undefined, headers: Object.fromEntries(new Headers(init?.headers)), ...(url.includes("?") && { query }) });
          return Response.json(body, { status, headers });
        }) as typeof fetch;
        const { response, receiptProblem } = await bridgeFetch(`https://pq402.com/api/v1${path}${query}`, undefined, { ...mainnetKeys, ...limits, fetch: web });
        expect([response.status, receiptProblem]).toEqual([200, null]);
        const paid = (await response.json()) as Json;
        const again = { body: seen.at(-1), query };
        expect((await call("POST", path, again)).body).toEqual({ ...paid, repeated: true });
        const headers = { "PAYMENT-SIGNATURE": encodeHeaderJson(seen.at(-1)!.paymentPayload) };
        expect((await call("GET", path, { headers, query })).body).toEqual({ ...paid, repeated: true });
        expect((await call("POST", path, { query })).body.accepts).toHaveLength(2);
        const elsewhere = (id: string) => redis.values.set(`pq402:pay:attempt:${paid.transaction as string}`, redis.values.get(`pq402:pay:attempt:${paid.transaction as string}`)!.replace(/"checkoutId":"[^"]+"/, `"checkoutId":"${id}"`));
        elsewhere("pl_1111111111111111");
        expect((await call("GET", path, { headers, query })).status).toBe(409);
        elsewhere(`paid-${path.split("/").at(-1)!}`);
        expect(await call("POST", path, { ...again, body: { ...seen.at(-1), orderDigest: "0".repeat(64) } })).toMatchObject({ status: 409, body: { error: "payment_already_used", charged: "unknown" } });
        for (const key of redis.values.keys()) if (key.startsWith("pq402:agent:mainnet-result:")) redis.values.delete(key);
        expect((await call("POST", path, again)).status).toBe(410);
        expect((await call("GET", path, { headers, query })).status).toBe(410);
        expect((await call("POST", path, { query, ...big })).status).toBe(413);
        for (const method of ["GET", "POST"]) expect((await call(method, path, { query: "?x=1" })).status).toBe(400);
      }
      expect(bridge.landed.size).toBe(2);
    });

    it("links: created, read, paused, paid and refused", async () => {
      const { id, token } = await create("links", {
        promoCodes: [{ code: "TENOFF", percentBps: 1_000 }], customerFields: { email: "required" }, redirectUrl: "https://shop.example/thanks",
        splits: [{ payTo: shopWallet, bps: 9_000 }, { payTo: partner, bps: 1_000 }],
      });
      const params = { id };
      expect((await call("GET", "/pay/links/{id}", { params })).body.link).toMatchObject({ id, status: "active", acceptsPromoCodes: true });
      expect((await call("GET", "/pay/{id}", { params })).body).toMatchObject({ error: "customer_required" });
      expect((await call("POST", "/pay/{id}", { params, body: {} })).body.error).toBe("customer_required");
      expect((await call("GET", "/pay/{id}", { params, headers: { "PAYMENT-SIGNATURE": "!" } })).status).toBe(400);

      const seen: Json[] = [];
      const paid = await pay(id, { promoCode: "tenoff", customer: { email: "buyer@example.com" } }, seen);
      expect(paid).toMatchObject({ order: { discount: "200000", total: "1800000" }, redirectUrl: "https://shop.example/thanks" });
      expect(paid.order.splits).toEqual([{ payTo: shopWallet, bps: 9_000, amount: "1620000" }, { payTo: partner, bps: 1_000, amount: "180000" }]);
      expect(verifyCheckoutReceipt(paid, deriveMlDsa65Keypair(fill(3)).publicKey)).toEqual({ valid: true });
      expect(customerCommitment({ email: "buyer@example.com" }, paid.customerSalt!)).toBe(paid.order.customerCommitment);
      // The same request again gives the same receipt, and no second payment.
      const again = await call("POST", "/pay/{id}", { params, body: seen.at(-1) });
      expect(again.body).toMatchObject({ repeated: true, id: paid.id });
      expect(edgenet.sent).toHaveLength(1);
      expect((await call("GET", "/pay/receipts/{receiptId}", { params: { receiptId: paid.id } })).body).toMatchObject({ order: paid.order, receipt: paid.receipt });
      expect((await call("GET", "/pay/receipts/{receiptId}")).status).toBe(404);

      const other = await create("links", {}, bearer(token));
      expect((await call("POST", "/pay/{id}", { params: { id: other.id }, body: seen.at(-1) })).status).toBe(409);
      const inHeader = { "PAYMENT-SIGNATURE": encodeHeaderJson(seen.at(-1)!.paymentPayload) };
      expect((await call("GET", "/pay/{id}", { params, headers: inHeader })).body).toMatchObject({ repeated: true });
      expect((await call("GET", "/pay/{id}", { params: { id: other.id }, headers: inHeader })).status).toBe(409);

      const change = (body: unknown, headers = bearer(token)) => call("POST", "/pay/links/{id}", { params, body, headers });
      expect((await change({ status: "gone" })).status).toBe(400);
      expect((await change({ status: "paused" }, unknownToken)).status).toBe(401);
      expect((await call("POST", "/pay/links/{id}", { body: { status: "paused" }, headers: bearer(token) })).status).toBe(404);
      expect((await change(`"${"a".repeat(33_000)}"`)).status).toBe(413);
      expect(await change({ fulfillment: { kind: "text", value: "x" } })).toMatchObject({ status: 409, body: { error: "fulfillment_not_configured" } });
      expect((await change({ status: "paused" })).body.link).toMatchObject({ status: "paused" });
      for (const method of ["GET", "POST"]) expect((await call(method, "/pay/{id}", { params })).body.error).toBe("link_paused");
      for (const method of ["GET", "POST"]) expect((await call(method, "/pay/{id}")).status).toBe(404);
      expect((await call("GET", "/pay/links/{id}")).status).toBe(404);
      expect((await call("POST", "/pay/{id}", { params, ...big })).status).toBe(413);

      const mine = (await call("GET", "/pay/dashboard", { headers: bearer(token) })).body;
      expect(mine).toMatchObject({ view: "merchant", payments: [{ id: paid.id, customer: { email: "buyer@example.com" } }] });
      const open = await call("GET", "/pay/dashboard", { query: `?wallet=${shopWallet}` });
      expect(open.body).toMatchObject({ view: "public", payments: [{ amount: "1800000", transaction: paid.payment.transaction }] });
      expect(JSON.stringify(open.body)).not.toMatch(new RegExp(`buyer@example|${paid.id}`));
      expect((await call("GET", "/pay/dashboard")).status).toBe(401);
      expect((await call("GET", "/pay/dashboard", { query: "?wallet=x" })).status).toBe(400);
    });

    it("sessions: one order, one payment", async () => {
      const first = await create("sessions", { orderId: "A-1", successUrl: "https://shop.example/thanks" });
      const headers = { ...bearer(first.token), "idempotency-key": "k-1" };
      const second = await create("sessions", { orderId: "A-1" }, headers);
      expect(await create("sessions", { orderId: "A-1" }, headers)).toMatchObject({ id: second.id });
      expect((await call("POST", "/checkout/sessions", { body: input({ orderId: "A-2" }), headers })).body.error).toBe("idempotency_key_reused");
      expect((await call("POST", "/checkout/sessions", { body: input(), headers: { "idempotency-key": "k" } })).body.error).toBe("merchant_token_required");
      expect((await call("POST", "/checkout/sessions", { body: input(), headers: unknownToken })).status).toBe(201); // A token of the seller's own making.
      expect((await call("POST", "/checkout/sessions", { body: input(), headers: bearer("wrong") })).status).toBe(401);
      expect((await call("POST", "/pay/links", { body: input(), headers: bearer("wrong") })).status).toBe(401);
      for (const path of ["/checkout/sessions", "/pay/links"]) {
        expect((await call("POST", path, big)).status).toBe(413);
        expect((await call("POST", path, { body: input({ price: 1 }) })).body.error).toBe("unknown_field");
      }

      expect((await call("GET", "/pay/{id}", { params: { id: first.id } })).body.error).toBe("checkout_replaced");
      const paid = await pay(second.id);
      expect(paid.order.customerCommitment).toMatch(/^[0-9a-f]{64}$/);
      expect(await reason(pay(second.id))).toBe("order_already_paid");
      expect((await call("POST", "/checkout/sessions", { body: input({ orderId: "A-1" }), headers: bearer(first.token) })).body.error).toBe("order_already_paid");
      const params = { id: second.id };
      expect((await call("GET", "/checkout/sessions/{id}", { params })).body).not.toHaveProperty("orderId");
      expect((await call("GET", "/checkout/sessions/{id}", { params, headers: bearer(first.token) })).body).toMatchObject({ orderId: "A-1", session: { status: "paid", receiptId: paid.id } });
      expect((await call("GET", "/checkout/sessions/{id}", { params, headers: bearer("wrong") })).status).toBe(401);
      expect((await call("GET", "/checkout/sessions/{id}")).status).toBe(404);
      expect((await call("GET", "/pay/dashboard", { headers: bearer(first.token) })).body.sessions).toMatchObject([{ orderId: "A-1", status: "paid" }, { id: first.id, status: "paid" }]);
    });

    it("agent credits: the seller gets a session that its own server can charge", async () => {
      const { id, token } = await create("links", { mode: "agent-credits", creditLifetimeSeconds: 3_600, webhookUrl: "https://shop.example/hook" });
      expect((await call("GET", "/pay/{id}", { params: { id } })).body).toMatchObject({ error: "credit_required", accepts: [{ extra: { credit: { cap: "2000000", lifetimeSeconds: 3_600 } } }] });
      const seen: Json[] = [];
      seller.received.length = 0;
      const { credit, order } = await pay(id, {}, seen);
      expect(order.creditSessionId).toBe(sessionIdOf(credit!.open.fields));
      const event = JSON.parse(seller.received[0]!.body) as { data: { credit: SignedSessionOpen } };
      expect(event.data.credit).toEqual(credit!.open);
      expect(await verifySettlementWebhook({ ...seller.received[0]!, publicKey: deriveMlDsa65Keypair(fill(3)).publicKey })).toMatchObject({ valid: true });

      // The credit of one payment doesn't fit another.
      const { paymentPayload } = seen.at(-1)!;
      const second = await preparePayment(`https://pq402.com/api/v1/pay/${id}`, new Response(JSON.stringify((await call("GET", "/pay/{id}", { params: { id } })).body), { status: 402 }), { signer: wallet(4), fetch: hosted() });
      expect(second.payload).not.toEqual(paymentPayload);
      const wrong = { credit: credit!.open, paymentPayload: second.payload };
      expect((await call("POST", "/pay/{id}", { params: { id }, body: wrong })).body.error).toBe("credit_mismatch");

      // Webhooks: a test, a retry, and every refusal.
      const payments = ((await call("GET", "/pay/dashboard", { headers: bearer(token) })).body as { payments: Array<{ id: string; webhook: { status: string } }> }).payments;
      expect(payments).toMatchObject([{ webhook: { status: "delivered" } }]);
      const plain = await create("links", {}, bearer(token));
      await pay(plain.id, { signer: wallet(5) });
      const unhooked = ((await call("GET", "/pay/dashboard", { headers: bearer(token) })).body as { payments: Array<{ id: string }> }).payments[0]!.id;
      seller.status = 500;
      expect((await call("POST", "/pay/webhooks/test", { body: { checkoutId: id }, headers: bearer(token) })).body).toMatchObject({ httpStatus: 500, problem: "http_status" });
      seller.status = 204;
      expect((await call("POST", "/pay/webhooks/retry", { body: { paymentId: payments[0]!.id }, headers: bearer(token) })).body).toMatchObject({ webhook: { status: "delivered", attempts: 2 } });
      for (const [path, body, missing] of [["/pay/webhooks/test", { checkoutId: plain.id }, { checkoutId: "pl_1111111111111111" }], ["/pay/webhooks/retry", { paymentId: unhooked }, { paymentId: "0".repeat(64) }]] as const) {
        expect((await call("POST", path, { body, headers: bearer(token) })).body.error).toBe("webhook_not_configured");
        expect((await call("POST", path, { body: missing, headers: bearer(token) })).status).toBe(404);
        expect((await call("POST", path, { body })).status).toBe(401);
        expect((await call("POST", path, { ...big, headers: bearer(token) })).status).toBe(413);
      }
    });

    it("Mainnet: the signed transaction, reviews and QR codes", async () => {
      const redis = await loadMainnet();
      const { id, token } = await create("links", { ...onMainnet, splits: [{ payTo: shopWallet, bps: 7_500 }, { payTo: partner, bps: 2_500 }] });
      const params = { id };
      const seen: Json[] = [];
      const paid = await pay(id, mainnetKeys, seen);
      expect([bridge.usdc.get(shopWallet), bridge.usdc.get(partner)]).toEqual([1_500_000n, 500_000n]);
      expect(paid.receipt.fields.order).toBe(orderDigest(paid.order));

      const reviewed = await create("links", { ...onMainnet, requireQavviCapsule: true }, bearer(token));
      const refused: Json[] = [];
      expect(await reason(pay(reviewed.id, mainnetKeys, refused))).toBe("qavvi_review_required");
      const unreviewed = { params: { id: reviewed.id } };
      expect((await call("POST", "/pay/{id}", { ...unreviewed, body: refused.at(-1) })).body.error).toBe("qavvi_review_required");
      const inHeader = { "PAYMENT-SIGNATURE": encodeHeaderJson(refused.at(-1)!.paymentPayload) };
      expect((await call("GET", "/pay/{id}", { ...unreviewed, headers: inHeader })).status).toBe(403);
      expect((await call("GET", "/pay/{id}", unreviewed)).body).toMatchObject({ error: "qavvi_review_required", accepts: [] });
      const evidenced = await pay(reviewed.id, { ...mainnetKeys, review: ({ challenge }) => ({ evidence: { challenge } }) });
      expect(evidenced.receipt.fields).toMatchObject({ transactionDigest: expect.stringMatching(/^[0-9a-f]{64}$/), qavviCapsuleReview: expect.stringMatching(/^[0-9a-f]{64}$/) });
      // The transfer in it has landed under its real name, so nobody may say that it cost nothing.
      const changed = structuredClone(seen.at(-1)!) as { paymentPayload: { payload: { signedTransaction: string; transaction: string } } };
      changed.paymentPayload.payload.transaction = base58Encode(new Uint8Array(64).fill(9));
      expect(await call("POST", "/pay/{id}", { params, body: changed })).toMatchObject({ status: 402, body: { error: "transaction_mismatch", charged: "unknown" } });

      // The page prices the order and signs. The phone gets the transaction and sends it by itself.
      const price = async (checkout: string) => (await call("POST", "/pay/{id}", { params: { id: checkout }, body: {} })).body as unknown as PaymentRequired;
      const authorize = async (checkout: string, change: object = {}) => {
        const { accepts: [terms], resource } = await price(checkout);
        const { splits, orderDigest: digest } = terms!.extra as { splits?: SplitPayment[]; orderDigest: string };
        const fields = {
          payTo: splits?.[0]!.payTo ?? terms!.payTo, amount: terms!.amount, asset: "USDC", resource: resource.url, nonce: "01".repeat(16),
          expiresAt: new Date(Date.now() + 600_000).toISOString(), order: digest, ...(splits && { splits }), ...change,
        };
        return { orderDigest: digest, authorization: signBridgeAuthorization(fields, mainnetKeys.authorizationKey) };
      };
      const code = async (checkout: string, change?: object) => call("POST", "/pay/{id}/qr", { params: { id: checkout }, body: await authorize(checkout, change) });
      expect((await code(id, { resource: "https://pq402.com/other" })).body.error).toBe("resource_mismatch");
      expect((await code(reviewed.id)).body.error).toBe("qr_not_available");
      expect((await call("POST", "/pay/{id}/qr", { params, body: { ...(await authorize(id)), orderDigest: "0".repeat(64) } })).body.error).toBe("order_expired");
      expect((await call("POST", "/pay/{id}/qr", { params, ...big })).status).toBe(413);
      expect((await call("POST", "/pay/{id}/qr", { body: {} })).status).toBe(404);

      const session = await create("sessions", { ...onMainnet, orderId: "B-1" }, bearer(token));
      const signed = await authorize(session.id);
      const { attemptId } = (await call("POST", "/pay/{id}/qr", { params: { id: session.id }, body: signed })).body as { attemptId: string };
      const qr = { params: { attemptId } };
      expect((await call("GET", "/pay/qr/{attemptId}", qr)).body.label).toBe("Example Shop");
      expect((await call("GET", "/pay/qr/{attemptId}/status", qr)).body.state).toBe("waiting");
      const transaction = async (account: string) => call("POST", "/pay/qr/{attemptId}", { ...qr, body: { account } });
      expect((await transaction("x")).status).toBe(400);
      const { body: handed } = await transaction(buyer.address);
      expect((await transaction(partner)).body.error).toBe("qr_in_use");
      expect(await reason(pay(session.id, mainnetKeys))).toBe("payment_processing");
      expect((await call("POST", "/checkout/sessions", { body: input({ ...onMainnet, orderId: "B-1" }), headers: bearer(token) })).body.error).toBe("order_processing");
      await bridge.rpc().sendTransaction(await buyer.signTransaction(base64ToBytes(handed.transaction as string)));
      const { body: state } = await call("GET", "/pay/qr/{attemptId}/status", qr);
      expect(state).toMatchObject({ state: "paid", receiptId: expect.stringMatching(/^[0-9a-f]{64}$/) });
      expect((await call("POST", "/pay/{id}/qr", { params: { id: session.id }, body: signed })).body.error).toBe("order_already_paid");
      expect((await transaction(buyer.address)).body.error).toBe("order_already_paid");

      const late = ((await code(id)).body as { attemptId: string }).attemptId;
      const key = [...redis.values.keys()].find((name) => name.endsWith(late))!;
      redis.values.set(key, JSON.stringify({ ...(JSON.parse(redis.values.get(key)!) as Json), expiresAt: new Date(0).toISOString() }));
      const expired = { params: { attemptId: late } };
      expect((await call("POST", "/pay/qr/{attemptId}", { ...expired, body: { account: buyer.address } })).body.error).toBe("qr_expired");
      expect((await call("GET", "/pay/qr/{attemptId}/status", expired)).body.state).toBe("expired");
      expect((await call("POST", "/pay/qr/{attemptId}", { ...qr, ...big })).status).toBe(413);
      expect((await call("POST", "/pay/qr/{attemptId}", { body: { account: buyer.address } })).status).toBe(404);
      for (const path of ["/pay/qr/{attemptId}", "/pay/qr/{attemptId}/status"]) expect((await call("GET", path)).status).toBe(404);
    });

    it("an account has at most 1,000 links", async () => {
      const redis = await loadMainnet();
      const { token } = await create("links", onMainnet);
      const [, index] = [...redis.sets].find(([name]) => name.endsWith(":links") && name.includes("by-account"))!;
      for (let i = 1; i < 1_000; i += 1) index.set(`pl_${i}`, i);
      expect((await call("POST", "/pay/links", { body: input(onMainnet), headers: bearer(token) })).body.error).toBe("too_many_links");
    });

    it("instant access: sold, opened, replaced and refused", async () => {
      const fulfillment = { kind: "url", value: "https://files.example.com/a", label: "Files" };
      const { id, token } = await create("sessions", { fulfillment });
      const params = { id };
      const headers = bearer(token);
      expect((await call("GET", "/pay/{id}", { params })).body).toMatchObject({ error: "fulfillment_key_required" });
      expect((await call("POST", "/pay/{id}", { params, body: {} })).body.error).toBe("fulfillment_key_required");
      const change = (body: unknown, more: object = { headers }) => call("POST", "/checkout/sessions/{id}", { params, body, ...more });
      expect((await change({ fulfillment: { ...fulfillment, label: "New" } })).body.session).toMatchObject({ fulfillment: { kind: "url", label: "New" } });
      expect((await change({ fulfillment: { kind: "url", value: "http://x.example" } })).body.error).toBe("invalid_fulfillment");
      expect((await change({ fulfillment }, {})).status).toBe(401);
      expect((await call("POST", "/checkout/sessions/{id}", { body: { fulfillment }, headers })).status).toBe(404);
      expect((await change(big.body)).status).toBe(413);
      const seen: Json[] = [];
      const paid = await pay(id, {}, seen);
      expect(paid.fulfillment).toEqual({ ...fulfillment, label: "New" });
      const { fulfillmentClaim, ...rest } = seen.at(-1)!;
      expect(typeof fulfillmentClaim).toBe("string");
      const other = await create("links", { fulfillment });
      const own = createUnlockKey(other.id);
      const terms = (await call("POST", "/pay/{id}", { params: { id: other.id }, body: { kemPublicKey: bytesToBase64(unlockKeyPair(own).publicKey) } })).body as unknown as { accepts: Array<{ extra: { orderDigest: string } }> };
      expect((await call("POST", "/pay/{id}", { params: { id: other.id }, body: { ...rest, orderDigest: terms.accepts[0]!.extra.orderDigest } })).status).toBe(409);
      const envelope = await call("GET", "/pay/receipts/{receiptId}/fulfillment", { params: { receiptId: paid.id } });
      expect(envelope.body).toMatchObject({ envelope: { v: "pq402-kem1", receiptId: paid.id } });
      expect((await call("GET", "/pay/receipts/{receiptId}/fulfillment")).body.error).toBe("fulfillment_not_found");
      expect((await change({ fulfillment: null })).body.session).toMatchObject({ fulfillment: null });
      expect((await change({ fulfillment })).status).toBe(409);
    });

    it("refuses everything while its store is down", async () => {
      await loadMainnet();
      const { id, token } = await create("links", onMainnet);
      const seen: Json[] = [];
      await pay(id, mainnetKeys, seen);
      storeDown();
      const headers = bearer(token);
      const requests: Array<[string, string, Parameters<typeof call>[2]?]> = [
        ["POST", "/pay/links", { body: input(onMainnet) }], ["GET", "/pay/links/{id}"], ["POST", "/pay/links/{id}", { body: { status: "paused" }, headers }],
        ["POST", "/checkout/sessions", { body: input(onMainnet) }], ["GET", "/checkout/sessions/{id}"], ["POST", "/checkout/sessions/{id}", { body: { fulfillment: null }, headers }], ["GET", "/pay/receipts/{receiptId}/fulfillment"], ["GET", "/pay/{id}"], ["POST", "/pay/{id}", { body: seen.at(-1) }],
        ["POST", "/pay/{id}/qr", { body: {} }], ["GET", "/pay/qr/{attemptId}"], ["POST", "/pay/qr/{attemptId}", { body: { account: buyer.address } }], ["GET", "/pay/qr/{attemptId}/status"],
        ["GET", "/pay/receipts/{receiptId}"], ["GET", "/pay/dashboard", { headers }], ["POST", "/pay/webhooks/test", { body: { checkoutId: id }, headers }], ["POST", "/pay/webhooks/retry", { body: { paymentId: "0".repeat(64) }, headers }],
      ];
      for (const [method, path, init] of requests) {
        const answer = await call(method, path, init);
        expect(answer, `${method} ${path}`).toMatchObject({ status: 503, body: { error: "pay_store_unavailable" } });
        expect(JSON.stringify(answer.body)).not.toMatch(/api-key|store\.example|mainnet\.test/);
      }
    });
  });

  it("every documented answer was produced above", () => {
    const documented = Object.entries(doc.paths).flatMap(([path, item]) =>
      operations(item).flatMap(([method, operation]) => Object.keys(operation.responses).map((status) => `${method.toUpperCase()} ${path} ${status}`)),
    );
    expect([...produced].sort()).toEqual(documented.sort());
  });
});

describe("the examples are what the handlers answer", () => {
  const receiptKey = deriveMlDsa65Keypair(fill(3)).publicKey;
  /** Receipts carry a time and random signature bytes, so compare the rest and check the example's own signature. */
  const expectSameReceipt = (shown: unknown, real: unknown) => {
    const [a, b] = [shown, real] as [SignedDeliveryReceipt, SignedDeliveryReceipt];
    expect(verifyDeliveryReceipt(a, receiptKey)).toEqual({ valid: true });
    expect({ ...a.fields, settledAt: "" }).toEqual({ ...b.fields, settledAt: "" });
    expect(a.publicKey).toBe(b.publicKey);
  };

  it("/verify and /settle", async () => {
    const request = example("/paths/~1verify/post/requestBody/content/application~1json", "exact-price");
    expect(request).toEqual(vector("exact-price"));
    expect((await call("POST", "/verify", { body: request })).body).toEqual(example(media("/verify", "post", 200), "exact-price"));
    const low = await call("POST", "/verify", { body: vector("one-lamport-below-the-price") });
    expect(low.body).toEqual(example(media("/verify", "post", 400), "too-little"));

    const { receipt, ...settled } = (await call("POST", "/settle", { body: request })).body;
    const { receipt: shownReceipt, ...shown } = example(media("/settle", "post", 200), "exact-price");
    expect(shown).toEqual(settled);
    expectSameReceipt(shownReceipt, receipt);
    expect((await call("POST", "/settle", { body: request })).body).toEqual(example(media("/settle", "post", 400), "replayed"));
  });

  it("/demo/protected", async () => {
    expect((await call("GET", "/demo/protected")).body).toEqual(example(media("/demo/protected", "get", 402), "unpaid"));
    const request = example("/paths/~1demo~1protected/post/requestBody/content/application~1json", "payment");
    const { receipt, ...paid } = (await call("POST", "/demo/protected", { body: request, headers: { "PAYMENT-SIGNATURE": "body" } })).body;
    const { receipt: shownReceipt, ...shown } = example(media("/demo/protected", "post", 200), "paid");
    expect(shown).toEqual(paid);
    expectSameReceipt(shownReceipt, receipt);
  });

  it("/check", async () => {
    const shown = example(media("/check", "post", 200), "derived-address");
    const real = await call("POST", "/check", { body: example("/paths/~1check/post/requestBody/content/application~1json", "address") });
    expect({ ...real.body, checkedAt: shown.checkedAt }).toEqual(shown);
  });
});
