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

  it.each(["x-forwarded-for", "x-real-ip"])("counts an IPv6 network as one visitor in %s", (header) => {
    const from = (ip: string) => clientIp(new Request("https://pq402.com/api/v1/verify", { headers: { [header]: ip } }));
    expect(from("2001:db8:1:2::1")).toBe(from("2001:0DB8:1:2:aaaa:bbbb:cccc:dddd"));
    expect(from("2001:db8:1:3::1")).not.toBe(from("2001:db8:1:2::1"));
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

describe('who counts as one visitor', () => {
  it('is a whole IPv6 network, but a single IPv4 address', async () => {
    const { networkOf } = await import('@/lib/rate-limit');
    expect(networkOf('2001:db8:1:2::1')).toBe(networkOf('2001:0DB8:1:2:aaaa:bbbb:cccc:dddd'));
    expect(networkOf('2001:db8:1:3::1')).not.toBe(networkOf('2001:db8:1:2::1'));
    expect(networkOf('192.0.2.1')).toBe('192.0.2.1');
    expect(networkOf('::ffff:192.0.2.1')).not.toBe(networkOf('::ffff:192.0.2.2'));
  });
  it('shares one agent chat budget', async () => {
    const { countVisitor, VISITOR_MESSAGES_PER_HOUR } = await import('@/lib/agent-chat-store');
    for (let i = 0; i < VISITOR_MESSAGES_PER_HOUR; i++) await countVisitor(`2001:db8:9:9::${i + 1}`);
    expect(await countVisitor('2001:db8:9:9::ffff')).not.toEqual(await countVisitor('2001:db8:9:8::1'));
  });
});
