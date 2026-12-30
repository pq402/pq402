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

/**
 * A store that also keeps a short record of each settlement, from which a lost receipt can be handed out again. Optional: with a
 * `PaymentStore` that only claims and releases, payments work as before and `recoverReceipt` says that it isn't available.
 */
export interface SettlementStore extends PaymentStore {
  /**
   * Keeps `holder` with the claim, or `1` without one, so that a record can be tied to the exact claim it belongs to. It is new
   * for each attempt, so `claimHolder` tells whose claim it is if this throws after the claim was made.
   */
  claim(id: string, ttlSeconds: number, holder?: string): Promise<boolean>;
  /** What `claim` kept for the id, or null if it isn't claimed. */
  claimHolder(id: string): Promise<string | null>;
  /** The record under this id, or null. Records and claims with the same id are separate. */
  readRecord(id: string): Promise<string | null>;
  /**
   * In one atomic step: if the record is `from` (null for none), makes it `to` (null deletes it) and returns true.
   * Otherwise changes nothing and returns false.
   */
  replaceRecord(id: string, from: string | null, to: string | null, ttlSeconds: number): Promise<boolean>;
}

/** The store itself if it can keep settlement records, or null. */
export function settlementStore(store: PaymentStore): SettlementStore | null {
  const { claimHolder, readRecord, replaceRecord } = store as Partial<SettlementStore>;
  return [claimHolder, readRecord, replaceRecord].every((method) => typeof method === "function") ? (store as SettlementStore) : null;
}

/** What versions before 0.10.0 write for every claim. */
export const PLAIN_CLAIM = "1";
/** A finished record is about 5 KB. */
const DEFAULT_MAX_RECORDS = 10_000;

/** Single-process store. Use a shared store when more than one instance serves traffic. */
export class MemoryPaymentStore implements SettlementStore {
  private readonly claims = new Map<string, { holder: string; expiresAt: number }>();
  private readonly records = new Map<string, { text: string; expiresAt: number }>();
  private readonly now: () => number;
  private readonly maxRecords: number;

  /** Past `maxRecords`, 10,000 by default, the oldest settlement records are dropped. Claims never are. */
  constructor(options: { now?: () => number; maxRecords?: number } = {}) {
    this.now = options.now ?? (() => Date.now());
    this.maxRecords = options.maxRecords ?? DEFAULT_MAX_RECORDS;
  }

  async claim(id: string, ttlSeconds: number, holder = PLAIN_CLAIM): Promise<boolean> {
    const now = this.now();
    for (const [key, { expiresAt }] of this.claims) {
      if (expiresAt > now) break;
      this.claims.delete(key);
    }
    const existing = this.claims.get(id);
    if (existing && existing.expiresAt > now) return false;
    this.claims.delete(id);
    this.claims.set(id, { holder, expiresAt: now + ttlSeconds * 1000 });
    return true;
  }

  async release(id: string): Promise<void> {
    this.claims.delete(id);
  }

  async claimHolder(id: string): Promise<string | null> {
    const claim = this.claims.get(id);
    return claim && claim.expiresAt > this.now() ? claim.holder : null;
  }

  async readRecord(id: string): Promise<string | null> {
    const record = this.records.get(id);
    return record && record.expiresAt > this.now() ? record.text : null;
  }

  async replaceRecord(id: string, from: string | null, to: string | null, ttlSeconds: number): Promise<boolean> {
    const now = this.now();
    const held = this.records.get(id);
    if ((held && held.expiresAt > now ? held.text : null) !== from) return false;
    this.records.delete(id);
    if (to !== null) this.records.set(id, { text: to, expiresAt: now + ttlSeconds * 1000 });
    for (const [key, { expiresAt }] of this.records) {
      if (expiresAt > now && this.records.size <= this.maxRecords) break;
      this.records.delete(key);
    }
    return true;
  }
}

export interface RedisRestStoreOptions {
  /** Base URL of an Upstash-compatible Redis REST endpoint. */
  url: string;
  token: string;
  prefix?: string;
  fetch?: typeof fetch;
}

/** Compare and swap. An empty text stands for no record. */
const REPLACE_SCRIPT = `
if (redis.call('GET', KEYS[1]) or '') ~= ARGV[1] then return 0 end
if ARGV[2] == '' then redis.call('DEL', KEYS[1]) else redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3]) end
return 1`;

/**
 * A plain `GET` can go to a copy in another region that is a moment behind, and "no record" then says that nothing was sent. A
 * script that may write runs where the writes go. `EVAL_RO` doesn't.
 */
const READ_SCRIPT = "return redis.call('GET', KEYS[1])";

/** Shared store over the Upstash-compatible Redis REST API. Errors propagate, so settlement fails closed. */
export class RedisRestPaymentStore implements SettlementStore {
  private readonly options: RedisRestStoreOptions;
  private readonly prefix: string;

  constructor(options: RedisRestStoreOptions) {
    this.options = options;
    this.prefix = options.prefix ?? "pq402:payment:";
  }

  async claim(id: string, ttlSeconds: number, holder = PLAIN_CLAIM): Promise<boolean> {
    const result = await this.command(["SET", this.prefix + id, holder, "NX", "EX", String(ttlSeconds)]);
    if (result !== "OK" && result !== null) throw new Error("The payment store gave an unexpected answer");
    return result === "OK";
  }

  async release(id: string): Promise<void> {
    await this.command(["DEL", this.prefix + id]);
  }

  claimHolder(id: string): Promise<string | null> {
    return this.read(this.prefix + id);
  }

  readRecord(id: string): Promise<string | null> {
    return this.read(this.recordKey(id));
  }

  private async read(key: string): Promise<string | null> {
    const text = await this.command(["EVAL", READ_SCRIPT, "1", key]);
    if (text !== null && typeof text !== "string") throw new Error("The payment store gave an unexpected answer");
    return text;
  }

  async replaceRecord(id: string, from: string | null, to: string | null, ttlSeconds: number): Promise<boolean> {
    const done = await this.command(["EVAL", REPLACE_SCRIPT, "1", this.recordKey(id), from ?? "", to ?? "", String(ttlSeconds)]);
    if (done !== 0 && done !== 1) throw new Error("The payment store gave an unexpected answer");
    return done === 1;
  }

  private recordKey(id: string): string {
    return `${this.prefix}record:${id}`;
  }

  private async command(args: string[]): Promise<unknown> {
    const fetchImpl = this.options.fetch ?? fetch;
    const response = await fetchImpl(this.options.url, {
      method: "POST",
      headers: { authorization: `Bearer ${this.options.token}`, "content-type": "application/json" },
      body: JSON.stringify(args),
      // A claim that is given up on may have been made, and stays.
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`Payment store request failed (${response.status})`);
    const body = (await response.json()) as { result?: unknown; error?: string };
    if (body.error) throw new Error("Payment store command failed");
    return body.result;
  }
}
