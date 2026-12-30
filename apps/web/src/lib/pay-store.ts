import { paymentStore } from './facilitator';
import { PAY_KEEP } from './pay-rules';
import { redis, redisConfig } from './redis';

/** Every key of PQ402 Pay. The payment claims are the ones that the facilitator's own replay protection uses. */
const PREFIX = 'pq402:pay:';
const PAYMENT_CLAIMS = 'pq402:payment:';
export const payKeys = {
  checkout: (id: string) => `${PREFIX}checkout:${id}`,
  /** A priced order, by its digest. */
  order: (digest: string) => `${PREFIX}order:${digest}`,
  /** Which wallet was the first to pay a discounted order, by its digest. The receipt makes that digest public. */
  discountPaid: (digest: string) => `${PREFIX}discount-paid:${digest}`,
  /** One payment on its way, by its transaction. */
  attempt: (transaction: string) => `${PREFIX}attempt:${transaction}`,
  /** That a checkout's payment was refused and called free, so it is never sent. */
  refused: (transaction: string) => `${PREFIX}refused:${transaction}`,
  qr: (id: string) => `${PREFIX}qr:${id}`,
  receipt: (id: string) => `${PREFIX}receipt:${id}`,
  payment: (id: string) => `${PREFIX}payment:${id}`,
  customer: (id: string) => `${PREFIX}customer:${id}`,
  /** What a settled payment unlocked, encrypted to its buyer. */
  fulfillment: (id: string) => `${PREFIX}fulfillment:${id}`,
  account: (hash: string) => `${PREFIX}account:${hash}`,
  /** Which session a seller's own order belongs to, and whether it is paid. */
  orderLock: (account: string, hash: string) => `${PREFIX}order-id:${account}:${hash}`,
  idempotency: (account: string, hash: string) => `${PREFIX}idempotency:${account}:${hash}`,
  rate: (name: string) => `${PREFIX}rate:${name}`,
  claim: (transaction: string) => PAYMENT_CLAIMS + transaction,
  /** Sorted by time. */
  accountIndex: (hash: string, kind: 'links' | 'sessions' | 'payments') => `${PREFIX}by-account:${hash}:${kind}`,
  walletIndex: (wallet: string, kind: 'links' | 'payments') => `${PREFIX}by-wallet:${wallet}:${kind}`,
  paidIndex: (checkoutId: string) => `${PREFIX}paid:${checkoutId}`,
  /** Payments whose outcome isn't known yet, by when to look next. */
  unsettled: `${PREFIX}unsettled`,
};

/** Skips the comparison. */
export const ANY = '*';
export const KEEP_TTL = -1;
/** One key: what it has to hold now (null for nothing), and what it holds afterwards (null to delete it). Without `ttl`, in seconds, it is kept for good. */
export interface Change { key: string; from: string | null; to: string | null; ttl?: number }
/** `score` null removes the member. */
export interface IndexChange { key: string; member: string; score: number | null }

/**
 * One Mainnet transfer pays for one thing. Every route takes it with this one record before it delivers, `/settle` included, which
 * writes its own holder. Part of the same `commit` as the payment, so a crash can't leave one without the other. `holder` is what the record
 * holds now. Null if that is anyone else.
 */
export function mainnetClaim(transaction: string, holder: string | null, checkoutId: string): Change | null {
  const mine = `pay:${checkoutId}`;
  return holder === null || holder === mine ? { key: payKeys.claim(`mainnet:${transaction}`), from: holder, to: mine, ttl: PAY_KEEP.mainnetClaim } : null;
}

/**
 * Compare and swap over several keys. Every rule about payments is in a tested function, and this step makes its decision
 * atomic: everything is written, or nothing is because a key has changed since the decision was made on it.
 * Returns 0, or the position of the first key that has changed.
 */
export const COMMIT_SCRIPT = `
local n = tonumber(ARGV[1])
for i = 1, n do
  local want = ARGV[3 * i - 1]
  if want ~= '*' and (redis.call('GET', KEYS[i]) or '') ~= want then return i end
end
for i = 1, n do
  local value, ttl = ARGV[3 * i], ARGV[3 * i + 1]
  if value == '' then redis.call('DEL', KEYS[i])
  elseif ttl == '0' then redis.call('SET', KEYS[i], value)
  elseif ttl == '-1' then redis.call('SET', KEYS[i], value, 'KEEPTTL')
  else redis.call('SET', KEYS[i], value, 'EX', ttl) end
end
for i = n + 1, #KEYS do
  local at = 3 * n + 2 * (i - n)
  if ARGV[at] == '' then redis.call('ZREM', KEYS[i], ARGV[at + 1])
  else redis.call('ZADD', KEYS[i], ARGV[at], ARGV[at + 1]) end
end
return 0`;
export const COUNT_SCRIPT = `
local counts = {}
for i, key in ipairs(KEYS) do counts[i] = redis.call('ZCARD', key) end
return counts`;

type Entry = { until: number; value: string };
const shared = globalThis as typeof globalThis & { __pq402Pay?: { values: Map<string, Entry>; sets: Map<string, Map<string, number>> } };
const memory = (shared.__pq402Pay ??= { values: new Map(), sets: new Map() });
export function resetPayMemory(): void { memory.values.clear(); memory.sets.clear(); }

/** Memory is only for a single local server. Anywhere else, a missing or failing store throws, and no money moves. */
function usesRedis(): boolean {
  if (redisConfig()) return true;
  if (process.env.VERCEL) throw new Error('PQ402 Pay needs a shared store');
  return false;
}
function strange(): never { throw new Error('The store gave an unexpected answer'); }

function held(key: string): string | null {
  const entry = memory.values.get(key);
  if (entry && entry.until <= Date.now()) { memory.values.delete(key); return null; }
  return entry?.value ?? null;
}

export async function read(keys: string[]): Promise<Array<string | null>> {
  if (keys.length === 0) return [];
  if (!usesRedis()) return keys.map(held);
  const found = await redis(['MGET', ...keys]);
  if (!Array.isArray(found) || found.length !== keys.length || found.some((item) => item !== null && typeof item !== 'string')) strange();
  return found as Array<string | null>;
}

export async function commit(changes: Change[], indexes: IndexChange[] = []): Promise<boolean> {
  if (usesRedis()) {
    const answer = await redis([
      'EVAL', COMMIT_SCRIPT, String(changes.length + indexes.length), ...changes.map(({ key }) => key), ...indexes.map(({ key }) => key),
      String(changes.length), ...changes.flatMap(({ from, to, ttl }) => [from ?? '', to ?? '', String(ttl ?? 0)]),
      ...indexes.flatMap(({ score, member }) => [score === null ? '' : String(score), member]),
    ]);
    if (!Number.isInteger(answer) || (answer as number) < 0 || (answer as number) > changes.length) strange();
    return answer === 0;
  }
  const turn = commits.then(() => commitLocally(changes, indexes));
  commits = turn.catch(() => undefined);
  return turn;
}

/** One at a time, because a claim takes a moment. */
let commits: Promise<unknown> = Promise.resolve();
async function commitLocally(changes: Change[], indexes: IndexChange[]): Promise<boolean> {
  if (!changes.every(({ key, from }) => from === ANY || held(key) === from)) return false;
  // Locally the facilitator keeps its claims in its own memory, so a new claim is made there too.
  for (const { key, from, ttl } of changes) {
    if (!key.startsWith(PAYMENT_CLAIMS) || from === ANY || held(key) !== null) continue;
    if (await paymentStore().claim(key.slice(PAYMENT_CLAIMS.length), ttl!)) continue;
    // Another route has it. Written down here, so that `read` says so as it does with Redis.
    memory.values.set(key, { value: '1', until: Date.now() + ttl! * 1000 });
    return false;
  }
  for (const { key, to, ttl } of changes) {
    if (to === null) memory.values.delete(key);
    else memory.values.set(key, { value: to, until: ttl === KEEP_TTL ? (memory.values.get(key)?.until ?? Infinity) : ttl ? Date.now() + ttl * 1000 : Infinity });
  }
  for (const { key, member, score } of indexes) {
    const set = memory.sets.get(key) ?? new Map<string, number>();
    if (score === null) set.delete(member); else set.set(member, score);
    memory.sets.set(key, set);
  }
  return true;
}

/** Extends the life of something that would expire. What is kept for good stays that way. */
export async function touch(key: string, ttl: number): Promise<void> {
  if (usesRedis()) { await redis(['EXPIRE', key, String(ttl), 'XX']); return; }
  const entry = memory.values.get(key);
  if (entry && entry.until !== Infinity) entry.until = Date.now() + ttl * 1000;
}

export type Scored = { member: string; score: number };
/** Newest first, from just below `before`. */
export async function newest(key: string, before: number | null, count: number): Promise<Scored[]> {
  if (!usesRedis()) {
    return [...(memory.sets.get(key) ?? [])].map(([member, score]) => ({ member, score })).filter(({ score }) => before === null || score < before)
      .sort((a, b) => b.score - a.score).slice(0, count);
  }
  return pairs(await redis(['ZREVRANGEBYSCORE', key, before === null ? '+inf' : `(${before}`, '-inf', 'WITHSCORES', 'LIMIT', '0', String(count)]));
}
/** Whatever is due by `at`, the longest overdue first. */
export async function due(key: string, at: number, count: number): Promise<Scored[]> {
  if (!usesRedis()) {
    return [...(memory.sets.get(key) ?? [])].map(([member, score]) => ({ member, score })).filter(({ score }) => score <= at).sort((a, b) => a.score - b.score).slice(0, count);
  }
  return pairs(await redis(['ZRANGEBYSCORE', key, '-inf', String(at), 'WITHSCORES', 'LIMIT', '0', String(count)]));
}
function pairs(answer: unknown): Scored[] {
  if (!Array.isArray(answer) || answer.length % 2) strange();
  return Array.from({ length: answer.length / 2 }, (_, i) => {
    const score = Number(answer[2 * i + 1]);
    if (!Number.isFinite(score)) strange();
    return { member: String(answer[2 * i]), score };
  });
}
export async function sizes(keys: string[]): Promise<number[]> {
  if (keys.length === 0) return [];
  if (!usesRedis()) return keys.map((key) => memory.sets.get(key)?.size ?? 0);
  const answer = await redis(['EVAL', COUNT_SCRIPT, String(keys.length), ...keys]);
  if (!Array.isArray(answer) || answer.length !== keys.length || !answer.every(Number.isInteger)) strange();
  return answer as number[];
}
/** Keeps an index that strangers can add to from growing without end, and lets it go when nobody uses it any more. */
export async function trimIndex(key: string, keep: number, ttl: number): Promise<void> {
  if (usesRedis()) {
    await redis(['ZREMRANGEBYRANK', key, '0', String(-keep - 1)]);
    await redis(['EXPIRE', key, String(ttl)]);
    return;
  }
  const set = memory.sets.get(key);
  if (set && set.size > keep) for (const [member] of [...set].sort((a, b) => a[1] - b[1]).slice(0, set.size - keep)) set.delete(member);
}

async function addUse(name: string, windowSeconds: number, at: number, uses: 1 | -1): Promise<number> {
  const key = payKeys.rate(`${name}:${Math.floor(at / 1000 / windowSeconds)}`);
  if (usesRedis()) {
    await redis(['SET', key, '0', 'EX', String(windowSeconds), 'NX']);
    const used = await redis(['INCRBY', key, String(uses)]);
    if (!Number.isInteger(used)) strange();
    return used as number;
  }
  const used = Number(held(key) ?? '0') + uses;
  memory.values.set(key, { value: String(used), until: Date.now() + windowSeconds * 1000 });
  return used;
}

/** Takes one use of the fixed window that `at` is in, in one step. False if `limit` are taken. */
export async function takeUse(name: string, limit: number, windowSeconds: number, at: number): Promise<boolean> {
  if ((await addUse(name, windowSeconds, at, 1)) <= limit) return true;
  await giveUseBack(name, windowSeconds, at);
  return false;
}

/** Gives back what `takeUse` took, with the same `at`, so it goes to the window that it came from. Never leaves less than 0, which would allow more than the limit. */
export async function giveUseBack(name: string, windowSeconds: number, at: number): Promise<void> {
  if ((await addUse(name, windowSeconds, at, -1)) < 0) await addUse(name, windowSeconds, at, 1);
}

/** Counts one use in a fixed window. False once `limit` is exceeded. With 0 it counts nothing, and says if one more would be allowed. */
export async function countUse(name: string, limit: number, windowSeconds: number, uses: 0 | 1 = 1): Promise<boolean> {
  const key = payKeys.rate(`${name}:${Math.floor(Date.now() / 1000 / windowSeconds)}`);
  if (usesRedis()) {
    await redis(['SET', key, '0', 'EX', String(windowSeconds), 'NX']);
    const used = await redis(['INCRBY', key, String(uses)]);
    if (!Number.isInteger(used)) strange();
    return (used as number) - uses < limit;
  }
  const used = Number(held(key) ?? '0');
  memory.values.set(key, { value: String(used + uses), until: Date.now() + windowSeconds * 1000 });
  return used < limit;
}
