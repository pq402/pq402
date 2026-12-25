import { describe, expect, it } from "vitest";
import { clientIp, SlidingWindowRateLimiter } from "../src/lib/rate-limit";

describe("clientIp", () => {
  it("uses the first x-forwarded-for hop", () => {
    const request = new Request("https://pq402.com/api/v1/verify", {
      headers: { "x-forwarded-for": "203.0.113.10, 10.0.0.1", "x-real-ip": "198.51.100.2" },
    });
    expect(clientIp(request)).toBe("203.0.113.10");
  });

  it("falls back to x-real-ip", () => {
    const request = new Request("https://pq402.com/api/v1/verify", {
      headers: { "x-real-ip": "198.51.100.2" },
    });
    expect(clientIp(request)).toBe("198.51.100.2");
  });
});

describe("SlidingWindowRateLimiter", () => {
  it("allows up to the limit and then returns a retry delay", () => {
    let now = 1_000_000;
    const limiter = new SlidingWindowRateLimiter({ limit: 2, windowMs: 60_000, now: () => now });
    expect(limiter.check("a").allowed).toBe(true);
    expect(limiter.check("a").allowed).toBe(true);
    const blocked = limiter.check("a");
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(60);
    now += 60_000;
    expect(limiter.check("a").allowed).toBe(true);
  });

  it("tracks keys independently and bounds map growth", () => {
    const limiter = new SlidingWindowRateLimiter({ limit: 1, windowMs: 60_000, maxKeys: 2 });
    expect(limiter.check("one").allowed).toBe(true);
    expect(limiter.check("two").allowed).toBe(true);
    expect(limiter.check("three").allowed).toBe(true);
    expect(limiter.size).toBe(2);
    expect(limiter.check("one").allowed).toBe(true);
    expect(limiter.size).toBe(2);
  });
});
