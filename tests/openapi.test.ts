import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Validator } from "@seriousme/openapi-schema-validator";
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import {
  base58Encode,
  bridgeFetch,
  bytesToBase64,
  bytesToUtf8,
  createPaymentPayload,
  createPq402Client,
  createSessionClient,
  decodeHeaderJson,
  decryptPaidResponse,
  deriveMlDsa65Keypair,
  encodeHeaderJson,
  generateKemKeypair,
  MainnetRpc,
  mainnetWalletFromSecretKey,
  nextPaywall,
  sessionRequestHash,
  signSessionClose,
  signSessionOpen,
  signSessionVoucher,
  verifyDeliveryReceipt,
  type EncryptedResponse,
  type FacilitatorRequest,
  type PaymentRequired,
  type SessionVoucherFields,
  type SignedDeliveryReceipt,
  type SignedSessionOpen,
} from "@pq402xyz/sdk";
import { issueCertificate } from "../apps/web/src/lib/agent-policy.js";
import { FakeMainnet } from "../packages/sdk/test/fake-mainnet.js";
import { fakeEdgenet, fill, readVectors, wallet } from "./support.js";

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
const routeFiles = readdirSync(api, { recursive: true, encoding: "utf8" }).filter((file) => /(^|\/)route\.tsx?$/.test(file));
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
type Handler = (request: Request) => Response | Promise<Response>;
let routes: Record<string, Record<string, Handler>>;
let edgenet: ReturnType<typeof fakeEdgenet>;
let mainnet: (method: string) => unknown;
let store: (command: string[]) => unknown;
let bridge: FakeMainnet;

const base64Seed = (n: number) => bytesToBase64(fill(n));
/** Loads the routes afresh, since they cache answers and count requests in module state. No request leaves the process. */
async function load(env: Record<string, string> = {}) {
  vi.resetModules();
  vi.unstubAllEnvs();
  const names = ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"];
  names.push("PQ402_PAY_TO", "PQ402_EDGENET_RPC_URL", "PQ402_MAINNET_RPC_URL", "PQ402_DEMO_PRICE_LAMPORTS", "VERCEL");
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
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    const { host } = new URL(input);
    if (host === "edgenet.solana.com") return edgenet.fetch(input, init);
    const body = JSON.parse(String(init.body)) as { method: string } & string[];
    if (host === "store.example") return Response.json({ result: store(body) });
    if (host === "mainnet.test") return bridge.fetch(input, init);
    if (host === "api.mainnet-beta.solana.com") return Response.json({ result: mainnet(body.method) });
    throw new Error(`Unexpected request to ${host}`);
  });
  delete (globalThis as { __pq402Facilitator?: unknown }).__pq402Facilitator;

  const entries = routeFiles.map(async (file) => [`/${dirname(file)}`, (await import(resolve(api, file))) as Record<string, Handler>] as const);
  routes = Object.fromEntries(await Promise.all(entries));
}
beforeEach(() => load());
afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const produced = new Set<string>();
/** Calls the real handler and checks its status, headers and body against the document. */
async function call(method: string, path: string, init: { body?: unknown; headers?: Record<string, string> } = {}) {
  const body = init.body === undefined || typeof init.body === "string" ? init.body : JSON.stringify(init.body);
  const headers = { ...(body !== undefined && { "content-type": "application/json" }), ...init.headers };
  const response = await routes[path]![method]!(new Request(`https://pq402.com/api/v1${path}`, { method, headers, body }));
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
    expect(response.headers.get("content-type")).toBe("application/json");
    expectValid(`${documented.pointer}/content/application~1json/schema`, JSON.parse(raw), label);
  }
  produced.add(label);
  return { status: response.status, headers: response.headers, body: (raw ? JSON.parse(raw) : null) as Json };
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
    expect(JSON.parse(readFileSync(resolve(root, "apps/web/public/openapi.json"), "utf8"))).toEqual(parse(text));
  });

  it("lists every route and method, and no others", () => {
    const real = Object.entries(routes).flatMap(([path, module]) => METHODS.filter((method) => method in module).map((method) => `${method} ${path}`));
    const documented = Object.entries(doc.paths).flatMap(([path, item]) => Object.keys(item).map((method) => `${method.toUpperCase()} ${path}`));
    expect(real.length).toBeGreaterThan(0);
    expect(documented.sort()).toEqual(real.sort());
  });

  it("has examples that match their schemas", () => {
    let count = 0;
    (function walk(node: unknown, pointer: string): void {
      if (!node || typeof node !== "object") return;
      const { schema, examples } = node as Partial<Media>;
      if (schema && examples) {
        for (const [name, { value }] of Object.entries(examples)) {
          expectValid(`${pointer}/schema`, value, `${pointer} ${name}`);
          count += 1;
        }
        return;
      }
      for (const [key, value] of Object.entries(node)) walk(value, `${pointer}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`);
    })(closed, "");
    expect(count).toBe(text.match(/\bvalue:(?! \{ (?:type|\$ref):)/g)!.length);
  });

  it("lists the reason codes that PROTOCOL.md explains", () => {
    const protocol = readFileSync(resolve(root, "docs/PROTOCOL.md"), "utf8");
    for (const [heading, name] of [["From verify", "VerifyReason"], ["From settle", "SettleReason"]] as const) {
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
    await load({ KV_REST_API_URL: "https://store.example", KV_REST_API_TOKEN: "test" });
    store = () => {
      throw new Error("The store is down");
    };
    expect((await call("POST", "/settle", { body: vector("exact-price") })).body.errorReason).toBe("payment_store_unavailable");
    expect(edgenet.sent).toHaveLength(0);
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
    expect((await call("POST", "/demo/faucet", { body: { address } })).status).toBe(400);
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
    await client.call("mldsa44/address", { publicKey: bytesToBase64(wallet(2).publicKey) });

    const key = deriveMlDsa65Keypair(fill(51)), endpoint = "edgenet/slot", ids = { network, sessionId: session.id, facilitator: session.facilitator } as const;
    const voucher = (change: Partial<SessionVoucherFields> = {}, by = key) => ({ endpoint, voucher: signSessionVoucher({ ...ids, nonce: 4, amount: "50000", endpoint, requestHash: sessionRequestHash(endpoint), ...change }, by) });
    const good = voucher(), stranger = deriveMlDsa65Keypair(fill(52));
    for (const [body, status, error] of [
      ["{", 400, "invalid_json"], [{ ...good, more: 1 }, 400, "invalid_request"], [{ ...good, endpoint: "x" }, 400, "unknown_endpoint"], [{ ...good, input: { x: 1 } }, 400, "invalid_input"], [{ endpoint }, 400, "invalid_voucher"],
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

  it("GET /feed, with a payment on each network and without a store", async () => {
    expect((await call("GET", "/feed")).body).toEqual({ ok: true, available: false, count: 0, items: [] });
    await load({ KV_REST_API_URL: "https://store.example", KV_REST_API_TOKEN: "t" });
    const list: string[] = [];
    store = ([name, , value]) => (name === "LPUSH" ? list.unshift(value!) : name === "LRANGE" ? list : "OK");
    expect((await call("GET", "/feed")).body).toEqual(example(media("/feed", "get", 200), "empty"));
    const { body } = await call("POST", "/settle", { body: vector("exact-price") });
    list.unshift(JSON.stringify({ id: "5".repeat(87), mode: "solana-mainnet-bridge", bytes: null, asset: "USDC", settledAt: "2026-12-24T00:00:00.000Z" }));
    const feed = (await call("GET", "/feed")).body;
    expect(feed).toMatchObject({ count: 2, items: [{ bytes: null }, { id: body.transaction, bytes: edgenet.sent[0]!.length }] });
  });

  it("GET /discovery/resources lists each paid resource on the terms that its 402 answer asks for", async () => {
    const list = async (query = "") => {
      const response = await routes["/discovery/resources"]!.GET!(new Request(`https://pq402.com/api/v1/discovery/resources${query}`));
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
      Object.entries(item).flatMap(([method, operation]) => {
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
      expect(body.retryAfterSeconds).toBe(wait);
      // The window started with the first request, a moment ago.
      expect(wait).toBeGreaterThan(limit.windowSeconds - 20);
      expect(wait).toBeLessThanOrEqual(limit.windowSeconds);
    }
    expect(limited).toHaveLength(18);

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

  it("every documented answer was produced above", () => {
    const documented = Object.entries(doc.paths).flatMap(([path, item]) =>
      Object.entries(item).flatMap(([method, operation]) => Object.keys(operation.responses).map((status) => `${method.toUpperCase()} ${path} ${status}`)),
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
    const request = example("/components/requestBodies/Payment/content/application~1json", "exact-price");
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
