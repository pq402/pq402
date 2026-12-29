import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkoutUrl, payOrigin } from "@/lib/pay-http";

const at = (url: string) => payOrigin(new Request(url));
const vercel = ["VERCEL", "VERCEL_URL", "VERCEL_BRANCH_URL", "VERCEL_PROJECT_PRODUCTION_URL", "PQ402_PUBLIC_URL"];

describe("the address in links, terms and receipts", () => {
  beforeEach(() => { for (const name of vercel) vi.stubEnv(name, ""); vi.spyOn(console, "error").mockImplementation(() => undefined); });
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it("is the one that is set, whatever address the request came to", () => {
    for (const value of ["https://pay.example.com", " https://pay.example.com/ ", "https://PAY.example.com:443"]) {
      vi.stubEnv("PQ402_PUBLIC_URL", value);
      for (const url of ["http://localhost:3000/x", "https://evil.example/x", "https://pq402.com/x"]) expect(at(url)).toBe("https://pay.example.com");
      expect(checkoutUrl(new Request("http://localhost:3000/x"), "pl_1")).toBe("https://pay.example.com/api/v1/pay/pl_1");
    }
    vi.stubEnv("PQ402_PUBLIC_URL", "http://localhost:4000");
    expect(at("http://127.0.0.1:3000/x")).toBe("http://localhost:4000");
  });

  it("is what it was before without that setting, and never what a visitor made up", () => {
    const local = [["http://localhost:3000/x", "http://localhost:3000"], ["http://127.0.0.1:3000/x", "http://127.0.0.1:3000"]];
    const always = [["https://pq402.com/x", "https://pq402.com"], ["https://www.pq402.com/x", "https://www.pq402.com"], ["https://evil.example/x", "https://pq402.com"], ["https://pay.example.com/x", "https://pq402.com"]];
    for (const [url, origin] of [...local, ...always]) expect([url, at(url!)]).toEqual([url, origin]);
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_URL", "pq402-abc.vercel.app");
    for (const [url, origin] of [...always, ["http://localhost:3000/x", "https://pq402.com"], ["https://pq402-abc.vercel.app/x", "https://pq402-abc.vercel.app"]]) expect([url, at(url!)]).toEqual([url, origin]);
  });

  it("refuses a setting that isn't an address buyers can pay at", () => {
    for (const bad of ["pay.example.com", "http://pay.example.com", "https://pay.example.com/shop", "https://pay.example.com/?a", "https://pay.example.com/#a", "https://user:pw@pay.example.com", "javascript:alert(1)", "https://"]) {
      vi.stubEnv("PQ402_PUBLIC_URL", bad);
      expect(() => at("http://localhost:3000/x"), bad).toThrow("PQ402_PUBLIC_URL");
    }
  });

  it("is also what /status, /supported and the endpoints of the facilitator name", async () => {
    vi.stubEnv("KV_REST_API_URL", ""); vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const [value, origin] of [["", "https://pq402.com"], ["https://pay.example.com", "https://pay.example.com"]]) {
      vi.stubEnv("PQ402_PUBLIC_URL", value);
      delete (globalThis as { __pq402Facilitator?: unknown }).__pq402Facilitator;
      const { getFacilitator } = await import("@/lib/facilitator");
      expect(getFacilitator().getSupported()).toMatchObject({ origin, apiBase: `${origin}/api/v1` });
    }
    delete (globalThis as { __pq402Facilitator?: unknown }).__pq402Facilitator;
  });
});
