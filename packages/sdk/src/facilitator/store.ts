/**
 * Records which payments have been used. `claim` must be atomic: when several
 * callers race on the same id, exactly one receives `true`.
 */
export interface PaymentStore {
  /** Returns true when the id was unused and is now reserved. */
  claim(id: string, ttlSeconds: number): Promise<boolean>;
  /** Frees an id whose transaction was never broadcast. */
  release(id: string): Promise<void>;
}

/** Single-process store. Use a shared store when more than one instance serves traffic. */
export class MemoryPaymentStore implements PaymentStore {
  private readonly claims = new Map<string, number>();
  private readonly now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? (() => Date.now());
  }

  async claim(id: string, ttlSeconds: number): Promise<boolean> {
    const now = this.now();
    for (const [key, expiresAt] of this.claims) {
      if (expiresAt > now) break;
      this.claims.delete(key);
    }
    const existing = this.claims.get(id);
    if (existing !== undefined && existing > now) return false;
    this.claims.delete(id);
    this.claims.set(id, now + ttlSeconds * 1000);
    return true;
  }

  async release(id: string): Promise<void> {
    this.claims.delete(id);
  }
}

export interface RedisRestStoreOptions {
  /** Base URL of an Upstash-compatible Redis REST endpoint. */
  url: string;
  token: string;
  prefix?: string;
  fetch?: typeof fetch;
}

/** Shared store over the Upstash-compatible Redis REST API. Errors propagate, so settlement fails closed. */
export class RedisRestPaymentStore implements PaymentStore {
  private readonly options: RedisRestStoreOptions;
  private readonly prefix: string;

  constructor(options: RedisRestStoreOptions) {
    this.options = options;
    this.prefix = options.prefix ?? "pq402:payment:";
  }

  async claim(id: string, ttlSeconds: number): Promise<boolean> {
    const result = await this.command(["SET", this.prefix + id, "1", "NX", "EX", String(ttlSeconds)]);
    return result === "OK";
  }

  async release(id: string): Promise<void> {
    await this.command(["DEL", this.prefix + id]);
  }

  private async command(args: string[]): Promise<unknown> {
    const fetchImpl = this.options.fetch ?? fetch;
    const response = await fetchImpl(this.options.url, {
      method: "POST",
      headers: { authorization: `Bearer ${this.options.token}`, "content-type": "application/json" },
      body: JSON.stringify(args),
    });
    if (!response.ok) throw new Error(`Payment store request failed (${response.status})`);
    const body = (await response.json()) as { result?: unknown; error?: string };
    if (body.error) throw new Error("Payment store command failed");
    return body.result;
  }
}
