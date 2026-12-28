import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import nextConfig from "../next.config";

const facilitator = vi.hoisted(() => ({ getStatus: vi.fn(), faucet: vi.fn() }));
vi.mock("@/lib/facilitator", () => ({ getFacilitator: () => facilitator, getReplayProtection: async () => ({ store: "memory", ready: true }) }));
// Its own checks are in test-network.test.ts.
vi.mock("@/lib/test-network", () => ({ testNetwork: async () => "up", wasGone: () => false }));

const ADDRESS = "AbTTdKwHfXn6qmxVcesUk3g8pyeo3TZsu7zP4wVKyQ9h";
let ip = 0;
beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); facilitator.getStatus.mockReset().mockResolvedValue({ ok: true, slot: 1 }); facilitator.faucet.mockReset(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("GET /api/v1/status", () => {
  const load = async () => {
    const { GET } = await import("@/app/api/v1/status/route");
    return (from = `198.51.100.${(ip += 1) % 250}`, origin?: string) => GET(new Request("https://pq402.com/api/v1/status", { headers: { "x-forwarded-for": from, ...(origin && { origin }) } }));
  };
  it("reads Edgenet once for everyone, then again after 10 seconds", async () => {
    const get = await load();
    const answers = await Promise.all(Array.from({ length: 40 }, () => get()));
    expect(answers.map((r) => r.status)).toEqual(Array(40).fill(200));
    expect(await answers[0]!.json()).toEqual({ ok: true, slot: 1, replayProtection: { store: "memory", ready: true }, testNetwork: "up" });
    expect(answers[0]!.headers.get("Cache-Control")).toBe("public, max-age=0, s-maxage=10");
    vi.advanceTimersByTime(9_999);
    await get();
    expect(facilitator.getStatus).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    await get();
    expect(facilitator.getStatus).toHaveBeenCalledTimes(2);
  });
  it("shares a reading, but not one visitor's CORS headers", async () => {
    const get = await load();
    expect((await get("203.0.113.1", "https://pq402.com")).headers.get("Access-Control-Allow-Origin")).toBe("https://pq402.com");
    const other = await get("203.0.113.2", "https://shop.example");
    expect([other.headers.get("Access-Control-Allow-Origin"), other.headers.get("Vary")]).toEqual(["*", "Origin"]);
  });
  it("serves an unhealthy reading for 10 seconds too, and keeps it out of shared caches", async () => {
    facilitator.getStatus.mockResolvedValue({ ok: false });
    const get = await load();
    const [first] = [await get(), await get()];
    expect([first.status, first.headers.get("Cache-Control"), facilitator.getStatus.mock.calls.length]).toEqual([503, "no-store", 1]);
  });
  it("forgets a reading that failed or hangs", async () => {
    const get = await load();
    facilitator.getStatus.mockRejectedValueOnce(new Error("down"));
    await expect(get()).rejects.toThrow("down");
    facilitator.getStatus.mockReturnValueOnce(new Promise(() => undefined));
    void get();
    vi.advanceTimersByTime(30_000);
    expect((await get()).status).toBe(200);
  });
  it("allows 60 requests a minute from one address", async () => {
    const get = await load();
    for (let i = 0; i < 60; i += 1) expect((await get("203.0.113.9")).status).toBe(200);
    const blocked = await get("203.0.113.9");
    expect([blocked.status, blocked.headers.get("Retry-After"), blocked.headers.get("Cache-Control")]).toEqual([429, "60", "no-store"]);
    expect((await get("203.0.113.10")).status).toBe(200);
  });
});

describe("unknown API paths", () => {
  it("answer JSON to every method", async () => {
    const route = await import("@/app/api/v1/[...slug]/route");
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"] as const) {
      const response = route[method](new Request("https://pq402.com/api/v1/nope", { method }));
      expect([response.status, response.headers.get("content-type"), response.headers.get("Access-Control-Allow-Origin")]).toEqual([404, "application/json", "*"]);
      expect(await response.json()).toEqual({ error: "NOT_FOUND", message: "Unknown API endpoint" });
    }
    expect(route.OPTIONS(new Request("https://pq402.com/api/v1/nope", { method: "OPTIONS" })).status).toBe(204);
  });
});

describe("POST /api/v1/demo/faucet", () => {
  const post = async (body: unknown) => (await import("@/app/api/v1/demo/faucet/route")).POST(new Request("https://pq402.com/api/v1/demo/faucet", { method: "POST", body: JSON.stringify(body) }));
  it("logs what went wrong and doesn't tell the caller", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const cause = new Error("connect ECONNREFUSED 10.0.0.7:8899 https://rpc.internal/?key=abc");
    facilitator.faucet.mockRejectedValue(cause);
    const response = await post({ address: ADDRESS });
    const body = await response.text();
    expect([response.status, JSON.parse(body).error]).toEqual([503, "faucet_unavailable"]);
    expect(body).not.toMatch(/ECONN|10\.0|rpc|key=/);
    expect(log).toHaveBeenCalledWith(expect.any(String), cause);
  });
  it.each(["abc", "0OIl", 7, { a: 1 }])("refuses %j as an address before asking Edgenet", async (address) => {
    const response = await post({ address });
    expect([response.status, (await response.json()).error]).toEqual([400, "invalid_address"]);
    expect(facilitator.faucet).not.toHaveBeenCalled();
  });
});

it("every address gets the basic security headers, and no strict content policy", async () => {
  const rules = await nextConfig.headers!();
  expect(nextConfig.poweredByHeader).toBe(false);
  expect(rules.find((rule) => rule.source === "/:path*")!.headers).toEqual([
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  ]);
  const policies = rules.flatMap((rule) => rule.headers).filter((header) => header.key === "Content-Security-Policy");
  expect(policies.map((header) => header.value)).toEqual(["frame-ancestors 'self'"]);
});
