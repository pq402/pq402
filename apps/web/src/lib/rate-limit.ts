export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface SlidingWindowOptions {
  limit: number;
  windowMs: number;
  maxKeys?: number;
  now?: () => number;
}

const DEFAULT_MAX_KEYS = 10_000;

/** Per-key sliding window. Oldest keys are dropped when the map exceeds maxKeys. */
export class SlidingWindowRateLimiter {
  readonly limit: number;
  readonly windowMs: number;
  readonly maxKeys: number;
  private readonly now: () => number;
  private readonly hits = new Map<string, number[]>();

  constructor(options: SlidingWindowOptions) {
    this.limit = options.limit;
    this.windowMs = options.windowMs;
    this.maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
    this.now = options.now ?? (() => Date.now());
  }

  get size(): number {
    return this.hits.size;
  }

  /** `cost` counts one request as several. A refused request counts as none. */
  check(key: string, cost = 1): RateLimitResult {
    const now = this.now();
    this.prune(now);
    const recent = (this.hits.get(key) ?? []).filter((stamp) => stamp > now - this.windowMs);
    if (recent.length + cost > this.limit) {
      const oldest = recent[recent.length + cost - this.limit - 1] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.touch(key, recent);
      return { allowed: false, retryAfterSeconds };
    }
    for (let i = 0; i < cost; i++) recent.push(now);
    this.touch(key, recent);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  reset(): void {
    this.hits.clear();
  }

  private touch(key: string, stamps: number[]): void {
    this.hits.delete(key);
    this.hits.set(key, stamps);
    while (this.hits.size > this.maxKeys) {
      const oldest = this.hits.keys().next().value;
      if (oldest === undefined) break;
      this.hits.delete(oldest);
    }
  }

  private prune(now: number): void {
    const cutoff = now - this.windowMs;
    for (const [key, stamps] of this.hits) {
      const recent = stamps.filter((stamp) => stamp > cutoff);
      if (recent.length === 0) this.hits.delete(key);
      else if (recent.length !== stamps.length) this.hits.set(key, recent);
    }
  }
}

/** Who a request counts for: an IPv4 address, or the whole /64 network of an IPv6 one. */
export function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return networkOf(first);
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return networkOf(realIp);
  return "unknown";
}

export const faucetRateLimiter = new SlidingWindowRateLimiter({ limit: 10, windowMs: 60_000 });
export const settleRateLimiter = new SlidingWindowRateLimiter({ limit: 30, windowMs: 60_000 });
/** Counted apart from `/settle`, for each visitor and for all Mainnet requests of a server, so asking for old receipts can't use up a seller's settlements. */
export const recoverRateLimiter = new SlidingWindowRateLimiter({ limit: 30, windowMs: 60_000 });
export const recoverMainnetTotalLimiter = new SlidingWindowRateLimiter({ limit: 60, windowMs: 60_000 });
export const verifyRateLimiter = new SlidingWindowRateLimiter({ limit: 60, windowMs: 60_000 });
export const protectedRateLimiter = new SlidingWindowRateLimiter({ limit: 60, windowMs: 60_000 });
/** Counts only what the host's cache doesn't answer. */
export const statusRateLimiter = new SlidingWindowRateLimiter({ limit: 60, windowMs: 60_000 });
export const feedRateLimiter = new SlidingWindowRateLimiter({ limit: 60, windowMs: 60_000 });
/** Wallet checks read Solana Mainnet: one limit per visitor, and one per server to stay inside the RPC allowance. */
export const checkRateLimiter = new SlidingWindowRateLimiter({ limit: 20, windowMs: 60_000 });
export const checkTotalLimiter = new SlidingWindowRateLimiter({ limit: 120, windowMs: 60_000 });

/** Social cards for shared checks. A card costs more to draw than a check, and crawlers share addresses. */
export const cardRateLimiter = new SlidingWindowRateLimiter({ limit: 60, windowMs: 60_000 });

/** Paid APIs do their work before they take the payment, and the agent playground signs and settles, so both have their own limit. */
export const paidRateLimiter = new SlidingWindowRateLimiter({ limit: 30, windowMs: 60_000 });
export const agentRateLimiter = new SlidingWindowRateLimiter({ limit: 30, windowMs: 60_000 });

/** Each request asks a paid model. Messages are also counted in the shared store. */
export const agentChatRateLimiter = new SlidingWindowRateLimiter({ limit: 30, windowMs: 60_000 });

/** Checking a Mainnet payment uses the same RPC allowance, so it also has a limit for each server. */
export const bridgeTotalLimiter = new SlidingWindowRateLimiter({ limit: 120, windowMs: 60_000 });

/** What one address can send of standard x402 payments, whatever they are worth. It takes six of them to use up the checks below. */
export const standardRateLimiter = new SlidingWindowRateLimiter({ limit: 20, windowMs: 60_000 });
/** Standard x402 payments: checks read our RPC server, and each settlement costs our fee payer SOL. Only valid payments count for the second. */
export const standardTotalLimiter = new SlidingWindowRateLimiter({ limit: 120, windowMs: 60_000 });
export const standardSettleTotalLimiter = new SlidingWindowRateLimiter({ limit: 30, windowMs: 60_000 });

/** A session calls often and cheaply. Opening takes two requests, and both it and closing settle on Edgenet. */
export const sessionOpenRateLimiter = new SlidingWindowRateLimiter({ limit: 20, windowMs: 60_000 });
export const sessionCallRateLimiter = new SlidingWindowRateLimiter({ limit: 300, windowMs: 60_000 });
/** Messages to the free MCP server. Its wallet checks also count against the limits of `/check`. */
export const mcpCheckRateLimiter = new SlidingWindowRateLimiter({ limit: 120, windowMs: 60_000 });
export const sessionCloseRateLimiter = new SlidingWindowRateLimiter({ limit: 20, windowMs: 60_000 });

/** PQ402 Pay. A checkout page polls while it waits for a phone. What is created is also counted in the shared store. */
export const payReadRateLimiter = new SlidingWindowRateLimiter({ limit: 120, windowMs: 60_000 });
export const payCreateRateLimiter = new SlidingWindowRateLimiter({ limit: 60, windowMs: 60_000 });
export const payRateLimiter = new SlidingWindowRateLimiter({ limit: 60, windowMs: 60_000 });
export const payWebhookRateLimiter = new SlidingWindowRateLimiter({ limit: 30, windowMs: 60_000 });
/** Requests of PQ402 Pay that ask Mainnet, for each server. */
export const payMainnetTotalLimiter = new SlidingWindowRateLimiter({ limit: 600, windowMs: 60_000 });

/** The paid APIs that take real money. New payments are also counted in the shared store. */
export const mainnetToolRateLimiter = new SlidingWindowRateLimiter({ limit: 60, windowMs: 60_000 });

/** The readiness scanner. New scans have a tighter limit of their own, in lib/readiness.ts. GitHub's image proxy asks for many badges. */
export const readinessRateLimiter = new SlidingWindowRateLimiter({ limit: 30, windowMs: 60_000 });
export const badgeRateLimiter = new SlidingWindowRateLimiter({ limit: 60, windowMs: 60_000 });

export function resetRateLimiters(): void {
  mainnetToolRateLimiter.reset();
  readinessRateLimiter.reset();
  badgeRateLimiter.reset();
  payReadRateLimiter.reset();
  payCreateRateLimiter.reset();
  payRateLimiter.reset();
  payWebhookRateLimiter.reset();
  payMainnetTotalLimiter.reset();
  sessionOpenRateLimiter.reset();
  sessionCallRateLimiter.reset();
  sessionCloseRateLimiter.reset();
  mcpCheckRateLimiter.reset();
  protectedRateLimiter.reset();
  paidRateLimiter.reset();
  agentRateLimiter.reset();
  agentChatRateLimiter.reset();
  checkRateLimiter.reset();
  checkTotalLimiter.reset();
  cardRateLimiter.reset();
  bridgeTotalLimiter.reset();
  standardRateLimiter.reset();
  standardTotalLimiter.reset();
  standardSettleTotalLimiter.reset();
  faucetRateLimiter.reset();
  feedRateLimiter.reset();
  statusRateLimiter.reset();
  settleRateLimiter.reset();
  recoverRateLimiter.reset();
  recoverMainnetTotalLimiter.reset();
  verifyRateLimiter.reset();
}

export function rateLimitExceeded(retryAfterSeconds: number): {
  body: { ok: false; error: "rate_limited"; retryAfterSeconds: number };
  headers: { "Retry-After": string };
} {
  return {
    body: { ok: false, error: "rate_limited", retryAfterSeconds },
    headers: { "Retry-After": String(retryAfterSeconds) },
  };
}

/** Who a visitor counts as. An IPv6 visitor usually has a whole /64 network, so all of it counts as one. */
export const networkOf = (ip: string) => (ip.includes(':') && !ip.includes('.') ? expandV6(ip) : ip);
const expandV6 = (ip: string) => {
  const [head = '', tail] = ip.split('::');
  const [first, last] = [head, tail ?? ''].map((part) => part.split(':').filter(Boolean)) as [string[], string[]];
  return [...first, ...(tail === undefined ? [] : Array<string>(Math.max(0, 8 - first.length - last.length)).fill('0')), ...last].slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '').toLowerCase()).join(':');
};
