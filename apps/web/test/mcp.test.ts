import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentFromKeypair, bytesToBase64, bytesToUtf8, createSessionClient, decryptPaidResponse, deriveMlDsa44Keypair, deriveMlDsa65Keypair, generateKemKeypair, MemoryPaymentStore, sessionRequestHash, sessionVoucherHash, signSessionVoucher,
  type EncryptedResponse, type Facilitator, type PaymentRequired, type SessionView,
} from "@pq402xyz/sdk";
import { LEGACY_VERSIONS, MCP_TOOLS, MCP_VERSION, META, toolName } from "../src/lib/mcp-rules";
import { resetRateLimiters, sessionCallRateLimiter, sessionOpenRateLimiter } from "../src/lib/rate-limit";
import { prepareCall } from "../src/lib/session-calls";
import { SESSION_ENDPOINTS, type SessionEndpoint } from "../src/lib/session-rules";
import { receiptKey, seed, stubFacilitator, StubEdgenet } from "./stub-edgenet";

let chain: StubEdgenet, facilitator: Facilitator, payments: MemoryPaymentStore;
vi.mock("@/lib/facilitator", () => ({ getFacilitator: () => facilitator, paymentStore: () => payments }));
vi.mock("../src/lib/facilitator", () => ({ getFacilitator: () => facilitator, paymentStore: () => payments }));
const mcp = await import("../src/app/api/v1/mcp/route");
const sessions = { open: (await import("../src/app/api/v1/sessions/open/route")).POST, call: (await import("../src/app/api/v1/sessions/call/route")).POST, close: (await import("../src/app/api/v1/sessions/close/route")).POST };

type Json = Record<string, unknown>;
type Answer = { jsonrpc: string; id?: string | number; result?: Json & { structuredContent?: Json; content?: { type: string; text: string }[]; isError?: boolean; _meta?: Json }; error?: { code: number; message: string; data?: Json } };
const META_NOW = { [META.version]: MCP_VERSION, [META.capabilities]: {} };
async function send(body: unknown, headers: Record<string, string | null> = {}) {
  const all = Object.entries({ "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }).filter((one): one is [string, string] => one[1] !== null);
  const response = await mcp.POST(new Request("http://localhost/api/v1/mcp", { method: "POST", headers: all, body: typeof body === "string" ? body : JSON.stringify(body) }));
  const text = await response.text();
  return { status: response.status, headers: response.headers, text, body: (text ? JSON.parse(text) : null) as Answer };
}
/** A correct request of the stateless revision, with changes. */
const modern = (method: string, params: Json = {}, meta: Json = {}, headers: Record<string, string | null> = {}) =>
  send({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: { ...META_NOW, ...meta } } }, { "MCP-Protocol-Version": MCP_VERSION, "Mcp-Method": method, ...(typeof params.name === "string" && { "Mcp-Name": params.name }), ...headers });
const legacy = (method: string, params?: Json, version: string | null = LEGACY_VERSIONS[0]) => send({ jsonrpc: "2.0", id: "a", method, params }, { "MCP-Protocol-Version": version });
const failure = ({ status, body }: Awaited<ReturnType<typeof send>>) => [status, body.error?.code];

const wallet = agentFromKeypair(deriveMlDsa44Keypair(seed(21))), key = deriveMlDsa65Keypair(seed(22));
const hosted = (async (url: string, init: RequestInit) => sessions[url.split("/").at(-1) as keyof typeof sessions](new Request(url, init))) as typeof fetch;
const client = () => createSessionClient({ wallet, sessionKey: key, receiptKey: bytesToBase64(receiptKey.publicKey), api: "http://localhost/api/v1", fetch: hosted, retryDelayMs: 0 });
const open = async () => (await client().open({ cap: 1_000_000 })).session;
const voucher = (session: SessionView, nonce: number, amount: number, { endpoint = "edgenet/slot", input = {}, kem }: { endpoint?: string; input?: object; kem?: string } = {}) =>
  signSessionVoucher({ network: "solana-edgenet-pq", sessionId: session.id, facilitator: session.facilitator, nonce, amount: String(amount), endpoint, requestHash: sessionRequestHash(endpoint, input, kem) }, key);

beforeEach(() => {
  vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  for (const name of ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "VERCEL", "VERCEL_URL", "VERCEL_BRANCH_URL"]) vi.stubEnv(name, "");
  resetRateLimiters();
  chain = new StubEdgenet(); payments = new MemoryPaymentStore(); facilitator = stubFacilitator(chain, payments);
});

describe("MCP transport", () => {
  it("answers the stateless revision without a handshake", async () => {
    const found = await modern("server/discover");
    expect(found.status).toBe(200);
    expect(found.headers.get("content-type")).toBe("application/json");
    expect(found.body.result).toMatchObject({ resultType: "complete", supportedVersions: [MCP_VERSION, ...LEGACY_VERSIONS], capabilities: { tools: {} }, ttlMs: expect.any(Number) as number, cacheScope: "public", _meta: { "io.modelcontextprotocol/serverInfo": { name: "pq402" } } });
    const listed = await modern("tools/list");
    expect(listed.body).toMatchObject({ jsonrpc: "2.0", id: 1, result: { resultType: "complete", tools: MCP_TOOLS } });
    expect(listed.body.result!._meta![META.serverMs]).toEqual(expect.any(Number));
    expect(listed.headers.get("mcp-session-id")).toBeNull();
  });

  it("answers clients that open with initialize", async () => {
    const hello = await legacy("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } }, null);
    expect(hello.body.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "pq402" }, capabilities: { tools: {} } });
    expect((await legacy("initialize", { protocolVersion: "1999-01-01" }, null)).body.result!.protocolVersion).toBe(LEGACY_VERSIONS[0]);
    const done = await send({ jsonrpc: "2.0", method: "notifications/initialized" }, { "MCP-Protocol-Version": LEGACY_VERSIONS[0] });
    expect([done.status, done.text]).toEqual([202, ""]);
    expect((await legacy("ping")).body.result).toBeDefined();
    const listed = await legacy("tools/list");
    expect(listed.body.result!.tools).toHaveLength(3);
    expect(listed.body.result).not.toHaveProperty("resultType");
    expect(failure(await legacy("server/discover"))).toEqual([200, -32601]);
  });

  it("wants headers that match the body", async () => {
    expect(failure(await modern("tools/list", {}, {}, { "MCP-Protocol-Version": null }))).toEqual([400, -32020]);
    expect(failure(await modern("tools/list", {}, {}, { "MCP-Protocol-Version": LEGACY_VERSIONS[0] }))).toEqual([400, -32020]);
    expect(failure(await modern("tools/list", {}, {}, { "Mcp-Method": "tools/call" }))).toEqual([400, -32020]);
    expect(failure(await modern("tools/call", { name: "edgenet_slot" }, {}, { "Mcp-Name": "txv2_size" }))).toEqual([400, -32020]);
    expect((await modern("tools/call", { name: "edgenet_slot" }, {}, { "Mcp-Name": `=?base64?${Buffer.from("edgenet_slot").toString("base64")}?=` })).status).toBe(200);
    const old = await modern("tools/list", {}, { [META.version]: "2030-01-01" }, { "MCP-Protocol-Version": "2030-01-01" });
    expect([...failure(old), old.body.error!.data]).toEqual([400, -32022, { supported: [MCP_VERSION, ...LEGACY_VERSIONS], requested: "2030-01-01" }]);
    expect(failure(await modern("tools/list", {}, { [META.capabilities]: undefined }))).toEqual([400, -32602]);
    expect(failure(await modern("ping"))).toEqual([404, -32601]);
  });

  it("refuses malformed bodies, and runs nothing", async () => {
    for (const [body, status, code] of [
      ["{", 400, -32700], [[{ jsonrpc: "2.0", id: 1, method: "ping" }], 400, -32600], [{ id: 1, method: "ping" }, 400, -32600], [{ jsonrpc: "2.0", id: null, method: "ping" }, 400, -32600], [{ jsonrpc: "2.0", id: 1.5, method: "ping" }, 400, -32600],
      [{ jsonrpc: "2.0", method: "tools/call" }, 400, -32600], [{ jsonrpc: "2.0", id: 1, method: "ping", params: [] }, 400, -32600], ["", 400, -32700], ["x".repeat(16_385), 413, -32600],
    ] as const) expect(failure(await send(body, { "MCP-Protocol-Version": LEGACY_VERSIONS[0] })), JSON.stringify(body).slice(0, 60)).toEqual([status, code]);
    expect(failure(await modern("tools/list", {}, {}, { "content-type": "text/plain" }))).toEqual([415, -32600]);
    expect(failure(await modern("tools/list", {}, {}, { accept: "text/html" }))).toEqual([406, -32600]);
    expect(failure(await modern("tools/list", { cursor: "x" }))).toEqual([400, -32602]);
    expect(failure(await modern("tools/call", { name: "__proto__" }))).toEqual([200, -32602]);
    for (const method of ["GET", "DELETE"] as const) {
      const response = mcp[method](new Request("http://localhost/api/v1/mcp", { method }));
      expect([response.status, response.headers.get("allow")]).toEqual([405, "POST, OPTIONS"]);
    }
  });

  it("refuses pages of other sites", async () => {
    vi.stubEnv("VERCEL_URL", "pq402-preview.vercel.app");
    for (const origin of ["https://evil.example", "null", "https://pq402.com.evil.example", "https://other.vercel.app", "http://pq402.com"]) expect(failure(await modern("tools/list", {}, {}, { origin })), origin).toEqual([403, -32600]);
    for (const origin of ["https://pq402.com", "https://www.pq402.com", "http://localhost:3000", "https://pq402-preview.vercel.app"]) expect((await modern("tools/list", {}, {}, { origin })).status, origin).toBe(200);
  });

  it("counts against the limits of the session endpoints", async () => {
    const calls = vi.spyOn(sessionCallRateLimiter, "check"), opens = vi.spyOn(sessionOpenRateLimiter, "check");
    await modern("tools/list");
    expect([calls.mock.calls.length, opens.mock.calls.length]).toEqual([1, 0]);
    let last = await modern("tools/call", { name: "edgenet_slot" });
    for (let i = 0; i < 20; i += 1) last = await modern("tools/call", { name: "edgenet_slot" });
    expect([...failure(last), last.body.error!.data]).toEqual([429, 429, { error: "rate_limited", charged: false, retryAfterSeconds: expect.any(Number) as number }]);
    expect(Number(last.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await hosted("http://localhost/api/v1/sessions/open", { method: "POST", body: "{}" })).status).toBe(429);
    for (let i = calls.mock.calls.length; i < 300; i += 1) await modern("tools/list");
    expect(failure(await modern("tools/list"))).toEqual([429, 429]);
  });
});

describe("paid MCP tools", () => {
  it("describes the inputs that the calls accept", () => {
    expect(MCP_TOOLS.map(({ name }) => name)).toEqual(Object.keys(SESSION_ENDPOINTS).map((one) => toolName(one as SessionEndpoint)));
    const publicKey = bytesToBase64(wallet.publicKey);
    for (const { name, inputSchema, _meta } of MCP_TOOLS) {
      expect(name).toMatch(/^[A-Za-z0-9_.-]{1,64}$/);
      const { endpoint, lamports } = _meta[META.price]!;
      expect(lamports).toBe(String(SESSION_ENDPOINTS[endpoint].lamports));
      const { properties = {}, required = [], additionalProperties } = inputSchema as { properties?: Record<string, { type: string; minimum: number; maximum: number }>; required?: string[]; additionalProperties: boolean };
      expect(additionalProperties).toBe(false);
      const with_ = (pick: "minimum" | "maximum") => Object.fromEntries(Object.entries(properties).map(([field, rule]) => [field, rule.type === "integer" ? rule[pick] : publicKey]));
      expect(() => prepareCall(endpoint, with_("minimum"))).not.toThrow();
      expect(() => prepareCall(endpoint, with_("maximum"))).not.toThrow();
      expect(() => prepareCall(endpoint, { ...with_("minimum"), extra: 1 })).toThrow();
      for (const field of required) expect(() => prepareCall(endpoint, { ...with_("minimum"), [field]: undefined })).toThrow();
      for (const [field, rule] of Object.entries(properties)) if (rule.type === "integer") for (const bad of [rule.minimum - 1, rule.maximum + 1]) expect(() => prepareCall(endpoint, { ...with_("minimum"), [field]: bad })).toThrow();
    }
  });

  it("answers an unpaid call with x402 terms", async () => {
    const { status, body } = await modern("tools/call", { name: "mldsa44_address" });
    const { isError, structuredContent, content } = body.result!, required = structuredContent as unknown as PaymentRequired;
    expect([status, isError, JSON.parse(content![0]!.text)]).toEqual([200, true, required]);
    expect(required).toMatchObject({ x402Version: 2, resource: { url: "mcp://tool/mldsa44_address" }, accepts: [{ network: "solana-edgenet-pq", amount: "1000000", extra: { session: { minCap: "1000000" }, mcp: { price: "20000", openUrl: "http://localhost/api/v1/sessions/open", voucher: META.voucher } } }] });
    expect(required.accepts[0]!.payTo).toBe(required.accepts[0]!.extra!.feePayer);
  });

  it("takes no payment in x402's own field, because nobody could claim the rest back", async () => {
    const { body } = await modern("tools/call", { name: "edgenet_slot" }, { [META.x402]: { x402Version: 2, payload: { transaction: "AAAA" } } });
    expect(body.result).toMatchObject({ isError: true, structuredContent: { x402Version: 2, error: expect.stringContaining("was not taken") as string } });
    expect(chain.sent).toEqual([]);
  });

  it("sells a result for a voucher, once", async () => {
    const session = await open(), signed = voucher(session, 1, 10_000);
    const { body } = await modern("tools/call", { name: "edgenet_slot", arguments: {} }, { [META.voucher]: signed });
    expect(body.result).toMatchObject({ isError: false, structuredContent: { slot: 9 }, _meta: { [META.session]: { charged: "10000", repeated: false, id: session.id, spent: "10000" } } });
    const again = await modern("tools/call", { name: "edgenet_slot", arguments: {} }, { [META.voucher]: signed });
    expect(again.body.result).toMatchObject({ structuredContent: body.result!.structuredContent, _meta: { [META.session]: { repeated: true, spent: "10000" } } });
    // A voucher for one tool buys no other, over either door.
    const other = await modern("tools/call", { name: "txv2_size", arguments: {} }, { [META.voucher]: voucher(session, 2, 20_000) });
    expect(other.body.result).toMatchObject({ isError: true, structuredContent: { ok: false, charged: false } });
    expect((await legacy("tools/call", { name: "edgenet_slot", arguments: {}, _meta: { [META.voucher]: voucher(session, 2, 20_000) } })).body.result).toMatchObject({ isError: false });
  });

  it("encrypts the result to the key that the voucher covers", async () => {
    const session = await open(), { publicKey, secretKey } = generateKemKeypair(), kem = bytesToBase64(publicKey), signed = voucher(session, 1, 10_000, { kem });
    const meta = { [META.voucher]: signed, [META.kem]: kem };
    const { body, text } = await modern("tools/call", { name: "edgenet_slot", arguments: {} }, meta);
    expect(body.result!.isError).toBe(false);
    expect(text).not.toContain("blockHeight");
    const envelope = body.result!.structuredContent as unknown as EncryptedResponse;
    expect(JSON.parse(bytesToUtf8(await decryptPaidResponse({ secretKey, receiptId: sessionVoucherHash(signed.fields), envelope })))).toMatchObject({ slot: 9 });

    const next = voucher(session, 2, 20_000, { kem }), otherKey = bytesToBase64(generateKemKeypair().publicKey);
    for (const [name, change, code] of [["swapped", { [META.kem]: otherKey }, "request_mismatch"], ["removed", { [META.kem]: undefined }, "request_mismatch"], ["short", { [META.kem]: "AAAA" }, "invalid_kem_public_key"], ["not text", { [META.kem]: 7 }, "invalid_kem_public_key"]] as const) {
      const refused = await modern("tools/call", { name: "edgenet_slot", arguments: {} }, { [META.voucher]: next, ...change });
      expect(refused.body.result, name).toMatchObject({ isError: true, structuredContent: { error: code, charged: false } });
    }
    // The stored answer of a paid call stays closed to a request without the key.
    const peek = await modern("tools/call", { name: "edgenet_slot", arguments: {} }, { ...meta, [META.kem]: undefined });
    expect(peek.body.result).toMatchObject({ isError: true, structuredContent: { error: "request_mismatch" } });
  });

  it("charges nothing for a failed lookup, and shows no cause", async () => {
    const session = await open();
    chain.down = true;
    const failed = await modern("tools/call", { name: "edgenet_slot", arguments: {} }, { [META.voucher]: voucher(session, 1, 10_000) });
    expect(failed.body.result).toMatchObject({ isError: true, structuredContent: { error: "resource_unavailable", charged: false } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    facilitator = null as unknown as Facilitator;
    const broken = await modern("tools/call", { name: "edgenet_slot" });
    expect([...failure(broken), broken.headers.get("retry-after")]).toEqual([503, -32603, "5"]);
    for (const { text } of [failed, broken]) expect(text).not.toMatch(/rpc\.example|secret|at .*\.ts/);
  });
});

describe("encrypted session calls over HTTP", () => {
  it("answers old clients as before, and new ones only encrypted", async () => {
    const buyer = client();
    await buyer.open({ cap: 1_000_000 });
    expect(await buyer.call("edgenet/slot")).not.toHaveProperty("encrypted");
    const paid = await buyer.call("mldsa44/address", { publicKey: bytesToBase64(wallet.publicKey) }, { encrypt: true });
    expect([paid.result.bump, paid.lamports]).toEqual([expect.any(Number), "20000"]);
    expect(paid.encrypted).toBeDefined();
    expect((await buyer.close()).refunded).toBe("970000");
  });

  it("refuses a bad key before anything is charged", async () => {
    const session = await open();
    for (const kemPublicKey of ["AAAA", 5, null, ""]) {
      const response = await hosted("http://localhost/api/v1/sessions/call", { method: "POST", body: JSON.stringify({ endpoint: "edgenet/slot", voucher: voucher(session, 1, 10_000), kemPublicKey }) });
      expect([response.status, await response.json()], String(kemPublicKey)).toEqual([400, expect.objectContaining({ error: "invalid_kem_public_key", charged: false })]);
    }
  });
});
