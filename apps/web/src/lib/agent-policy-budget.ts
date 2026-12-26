import { redis, redisConfig } from './redis';

/**
 * How much of each certificate's session cap is used. A payment is reserved before it settles and stays reserved,
 * so parallel requests can't share what is left. Each certificate and transaction ID can be reserved once.
 */
export type Reservation = { outcome: 'reserved' | 'already_used' | 'over_cap'; spent: number };
export interface Reserve { certificateId: string; transaction: string; lamports: number; cap: number; expiresAt: number; now: number }

const PREFIX = 'pq402:agent-policy:v1:';
/** Kept past the expiry, for payments still settling and for servers whose clocks differ. */
const KEEP_MS = 60 * 60 * 1000;
const OUTCOMES = ['over_cap', 'reserved', 'already_used'] as const;

export const RESERVE_SCRIPT = `
local spent = tonumber(redis.call('HGET', KEYS[1], 'spent') or '0')
if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 1 then return {2, spent} end
if spent + tonumber(ARGV[2]) > tonumber(ARGV[3]) then return {0, spent} end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
spent = redis.call('HINCRBY', KEYS[1], 'spent', ARGV[2])
redis.call('PEXPIRE', KEYS[1], ARGV[4])
return {1, spent}`;
export const RELEASE_SCRIPT = `
local held = redis.call('HGET', KEYS[1], ARGV[1])
if not held then return 0 end
redis.call('HDEL', KEYS[1], ARGV[1])
redis.call('HINCRBY', KEYS[1], 'spent', '-' .. held)
return 1`;

type Entry = { until: number; spent: number; payments: Map<string, number> };
const shared = globalThis as typeof globalThis & { __pq402AgentBudgets?: Map<string, Entry> };
const memory = (shared.__pq402AgentBudgets ??= new Map());

/** Memory is only for a single local server. Anywhere else, a missing or failing store throws, and nothing settles. */
function usesRedis(): boolean {
  if (redisConfig()) return true;
  if (process.env.VERCEL) throw new Error('The session budget needs a shared store');
  return false;
}

export async function reserve({ certificateId, transaction, lamports, cap, expiresAt, now }: Reserve): Promise<Reservation> {
  const keepMs = Math.max(0, expiresAt - now) + KEEP_MS;
  if (usesRedis()) {
    const answer = await redis(['EVAL', RESERVE_SCRIPT, '1', PREFIX + certificateId, transaction, String(lamports), String(cap), String(keepMs)]);
    const [code, spent] = Array.isArray(answer) ? answer.map(Number) : [];
    const outcome = OUTCOMES[code ?? -1];
    if (!outcome || !Number.isSafeInteger(spent)) throw new Error('The store gave an unexpected answer');
    return { outcome, spent: spent! };
  }
  for (const [id, entry] of memory) if (entry.until <= now) memory.delete(id);
  const entry = memory.get(certificateId) ?? { until: now + keepMs, spent: 0, payments: new Map() };
  if (entry.payments.has(transaction)) return { outcome: 'already_used', spent: entry.spent };
  if (entry.spent + lamports > cap) return { outcome: 'over_cap', spent: entry.spent };
  entry.payments.set(transaction, lamports);
  entry.spent += lamports;
  memory.set(certificateId, entry);
  return { outcome: 'reserved', spent: entry.spent };
}

/** Only for the request that made the reservation, and only when its payment was certainly not broadcast. */
export async function release(certificateId: string, transaction: string): Promise<void> {
  if (usesRedis()) { await redis(['EVAL', RELEASE_SCRIPT, '1', PREFIX + certificateId, transaction]); return; }
  const entry = memory.get(certificateId);
  const held = entry?.payments.get(transaction);
  if (!entry || held === undefined) return;
  entry.payments.delete(transaction);
  entry.spent -= held;
}
