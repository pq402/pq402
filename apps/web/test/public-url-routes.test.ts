import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentFromKeypair, createPaymentPayload, decodeHeaderJson, deriveMlDsa44Keypair, HEADER_PAYMENT_REQUIRED, MemoryPaymentStore, type Facilitator, type PaymentRequired, type SignedDeliveryReceipt } from "@pq402xyz/sdk";
import { MCP_VERSION, MCP_TOOLS, META } from "../src/lib/mcp-rules";
import { payRoute } from "../src/lib/pay-http";
import { PayRefusal } from "../src/lib/pay-refusal";
import { payRateLimiter, resetRateLimiters } from "../src/lib/rate-limit";
import { seed, stubFacilitator, StubEdgenet } from "./stub-edgenet";

let facilitator: Facilitator, payments: MemoryPaymentStore;
vi.mock("@/lib/facilitator", () => ({ getFacilitator: () => facilitator, paymentStore: () => payments, demoPriceLamports: () => "1000", neverSettle: async () => undefined }));
vi.mock("../src/lib/facilitator", () => ({ getFacilitator: () => facilitator, paymentStore: () => payments, demoPriceLamports: () => "1000", neverSettle: async () => undefined }));

type Route = Record<string, (request: Request) => Promise<Response>>;
const demo = (await import("../src/app/api/v1/demo/protected/route")) as unknown as Route;
const mcp = (await import("../src/app/api/v1/mcp/route")) as unknown as Route;
const chat = (await import("../src/app/api/v1/agent/chat/route")) as unknown as Route;
const open = (await import("../src/app/api/v1/sessions/open/route")) as unknown as Route;
const policy = (await import("../src/app/api/v1/agent-policy/execute/route")) as unknown as Route;
const snapshot = (await import("../src/app/api/v1/paid/solana-snapshot/route")) as unknown as Route;
const audit = (await import("../src/app/api/v1/paid/quantum-audit/route")) as unknown as Route;
const inspect = (await import("../src/app/api/v1/paid/txv2-inspect/route")) as unknown as Route;

const PUBLIC = "https://pay.example.com";
const post = (url: string, body: unknown, headers: HeadersInit = {}) => new Request(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const named = async (response: Response) => { expect(response.status).toBe(402); return ((await response.json()) as PaymentRequired).resource!.url; };
const tool = MCP_TOOLS[0]!.name;
const mcpBody = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: {}, _meta: { [META.version]: MCP_VERSION, [META.capabilities]: {} } } };

/** Asks each route for its terms. `suffix` is what the terms name after the origin. */
const routes: Array<{ path: string; suffix?: string; ask: (url: string) => Promise<string> }> = [
  { path: "/api/v1/demo/protected?a=1", ask: async (url) => named(await demo.GET!(new Request(url))) },
  { path: "/api/v1/paid/solana-snapshot", ask: async (url) => named(await snapshot.GET!(new Request(url))) },
  { path: "/api/v1/paid/quantum-audit", ask: async (url) => named(await audit.POST!(post(url, {}))) },
  { path: "/api/v1/paid/txv2-inspect", ask: async (url) => named(await inspect.POST!(post(url, {}))) },
  { path: "/api/v1/sessions/open", ask: async (url) => named(await open.POST!(post(url, { cap: "1000000" }))) },
  { path: "/api/v1/agent-policy/execute", suffix: "/api/v1/agent-policy/execute?endpoint=edgenet/epoch", ask: async (url) => named(await policy.POST!(post(url, { endpoint: "edgenet/epoch", amount: "2000000" }))) },
  {
    path: "/api/v1/mcp", suffix: "/api/v1/sessions/open",
    ask: async (url) => {
      const text = await (await mcp.POST!(post(url, mcpBody, { accept: "application/json, text/event-stream", "MCP-Protocol-Version": MCP_VERSION, "Mcp-Method": "tools/call", "Mcp-Name": tool }))).text();
      const [openUrl, closeUrl] = ["openUrl", "closeUrl"].map((name) => new RegExp(`"${name}":"([^"]+)"`).exec(text)?.[1]);
      expect(closeUrl, text).toBe(openUrl?.replace("/open", "/close"));
      return openUrl!;
    },
  },
  {
    path: "/api/v1/pay/pl_1", ask: async (url) => {
      const refused = await payRoute(new Request(url), payRateLimiter, async () => { throw new PayRefusal(402, "payment_expired", "Expired."); });
      return decodeHeaderJson<PaymentRequired>(refused.headers.get(HEADER_PAYMENT_REQUIRED)!).resource!.url;
    },
  },
];

beforeEach(() => {
  vi.unstubAllEnvs(); vi.restoreAllMocks();
  for (const name of ["PQ402_PUBLIC_URL", "KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "VERCEL", "ANTHROPIC_API_KEY"]) vi.stubEnv(name, "");
  resetRateLimiters();
  payments = new MemoryPaymentStore();
  facilitator = stubFacilitator(new StubEdgenet(), payments);
});

describe.each(routes)("the terms of $path", ({ path, suffix = path, ask }) => {
  it("name PQ402_PUBLIC_URL, whatever address the request came to", async () => {
    vi.stubEnv("PQ402_PUBLIC_URL", PUBLIC);
    for (const origin of ["http://localhost:3000", "https://evil.example"]) expect(await ask(origin + path)).toBe(PUBLIC + suffix);
  });
  it("name the address of the request without that setting, as before", async () => {
    for (const origin of ["https://pq402.com", "https://www.pq402.com", "https://pq402-abc.vercel.app", "http://localhost:3000", "http://127.0.0.1:3000", "https://other.example"]) expect(await ask(origin + path)).toBe(origin + suffix);
  });
});

describe("with PQ402_PUBLIC_URL", () => {
  it("the receipt names the same address as the terms", async () => {
    vi.stubEnv("PQ402_PUBLIC_URL", PUBLIC);
    const url = "http://localhost:3000/api/v1/demo/protected";
    const required = (await (await demo.GET!(new Request(url))).json()) as PaymentRequired;
    const paymentPayload = await createPaymentPayload({ required, requirements: required.accepts[0]!, keys: { agent: agentFromKeypair(deriveMlDsa44Keypair(seed(21))) } });
    const paid = await demo.POST!(post(url, { paymentPayload }));
    expect(paid.status).toBe(200);
    expect(((await paid.json()) as { receipt: SignedDeliveryReceipt }).receipt.fields.resource).toBe(`${PUBLIC}/api/v1/demo/protected`);
  });

  it("the chat takes messages from pages at that address, and still from no other site", async () => {
    const message = async (origin: string) => ((await (await chat.POST!(post("http://localhost:3000/api/v1/agent/chat", { text: "Hi" }, { origin, host: "localhost:3000" }))).json()) as { error?: string }).error;
    expect(await message(PUBLIC)).toBe("invalid_request");
    vi.stubEnv("PQ402_PUBLIC_URL", PUBLIC);
    expect(await message(PUBLIC)).not.toBe("invalid_request");
    expect(await message("http://localhost:3000")).not.toBe("invalid_request");
    for (const origin of ["https://evil.example", "http://pay.example.com", "https://pay.example.com.evil.example", "null"]) expect(await message(origin)).toBe("invalid_request");
  });
});
