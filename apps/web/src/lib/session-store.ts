import type { SessionLedger, SessionNetwork, SignedSessionStatement } from '@pq402xyz/sdk';
import { paymentStore } from './facilitator';
import { redis, redisConfig } from './redis';
import { SESSION_LIMITS } from './session-rules';

/** Set when the session opens, and never changed. */
export interface SessionTermsRecord {
  id: string;
  network: SessionNetwork;
  facilitator: string;
  /** The address that signed the deposit on-chain. Refunds go nowhere else. */
  payer: string;
  /** The session's ML-DSA-65 key, base64. */
  publicKey: string;
  cap: string;
  expiresAt: string;
  depositTransaction: string;
  resource: string;
  settledAt: string;
  refundableUntil: string;
}
export interface Refund {
  transaction: string;
  /** The signed transaction, base64. Kept until it is confirmed, so a retry sends the same one. */
  wire: string;
  lamports: string;
  lastValidBlockHeight: number;
}
export interface SessionState {
  ledger: SessionLedger;
  /** The last accepted call's result as JSON, for a repeat of a request whose answer was lost. */
  lastResult: string | null;
  closedAt: string | null;
  refund: Refund | null;
  statement: SignedSessionStatement | null;
}
/** `text` is the state exactly as it was stored. A change is written only while that is still what is stored. */
export interface StoredSession { terms: SessionTermsRecord; state: SessionState; text: string }

/** The same keys as payment replay protection, so one deposit can't also pay for something else. */
export const PAYMENT_PREFIX = 'pq402:payment:';
/** Long after a deposit's blockhash has expired, and far less than a session is kept: a session can't be made again from its deposit. */
export const DEPOSIT_CLAIM_SECONDS = 86_400;
const MARGIN_MS = 24 * 60 * 60 * 1000;
// The braces keep both keys of a session in one slot on a Redis cluster.
const keys = (id: string) => [`pq402:session:v1:{${id}}:terms`, `pq402:session:v1:{${id}}:state`] as const;

export const CREATE_SCRIPT = `
if redis.call('EXISTS', KEYS[2]) == 1 then return 0 end
redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[3])
redis.call('SET', KEYS[2], ARGV[2], 'PX', ARGV[3])
return 1`;
/**
 * Compare and swap. Every rule about nonces, amounts, the cap and closing is in one tested function, and this step makes it
 * atomic: the new state is stored only if nothing has changed since the state that the decision was made on.
 */
export const SWAP_SCRIPT = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'KEEPTTL')
return 1`;

type Entry = { until: number; terms: string; state: string };
const shared = globalThis as typeof globalThis & { __pq402Sessions?: Map<string, Entry>; __pq402Deposits?: Map<string, { until: number; id: string }> };
const memory = (shared.__pq402Sessions ??= new Map());
const deposits = (shared.__pq402Deposits ??= new Map());
function prune(): void {
  const now = Date.now();
  for (const map of [memory, deposits]) for (const [key, { until }] of map as Map<string, { until: number }>) if (until <= now) map.delete(key);
}

/** Memory is only for a single local server. Anywhere else, a missing or failing store throws, and no money moves. */
function usesRedis(): boolean {
  if (redisConfig()) return true;
  if (process.env.VERCEL) throw new Error('Sessions need a shared store');
  return false;
}
function changed(answer: unknown): boolean {
  if (answer !== 0 && answer !== 1) throw new Error('The store gave an unexpected answer');
  return answer === 1;
}

export async function readSession(id: string): Promise<StoredSession | null> {
  let found: unknown;
  if (usesRedis()) {
    found = await redis(['MGET', ...keys(id)]);
  } else {
    prune();
    const entry = memory.get(id);
    found = [entry?.terms ?? null, entry?.state ?? null];
  }
  if (!Array.isArray(found) || found.length !== 2) throw new Error('The store gave an unexpected answer');
  const [terms, text] = found as [unknown, unknown];
  if (terms === null && text === null) return null;
  if (typeof terms !== 'string' || typeof text !== 'string') throw new Error('The store gave an unexpected answer');
  return { terms: JSON.parse(terms) as SessionTermsRecord, state: JSON.parse(text) as SessionState, text };
}

/** False when the session already exists. It is left as it is. */
export async function createSession(terms: SessionTermsRecord, state: SessionState): Promise<boolean> {
  const until = Date.parse(terms.refundableUntil) + MARGIN_MS;
  const [a, b] = [JSON.stringify(terms), JSON.stringify(state)];
  if (usesRedis()) {
    return changed(await redis(['EVAL', CREATE_SCRIPT, '2', ...keys(terms.id), a, b, String(until - Date.now())]));
  }
  prune();
  if (memory.has(terms.id)) return false;
  memory.set(terms.id, { until, terms: a, state: b });
  return true;
}

/** False when the state changed after it was read. Read it again and decide again. */
export async function swapState({ terms: { id }, text }: StoredSession, next: SessionState): Promise<boolean> {
  const after = JSON.stringify(next);
  if (usesRedis()) return changed(await redis(['EVAL', SWAP_SCRIPT, '1', keys(id)[1], text, after]));
  const entry = memory.get(id);
  if (!entry || entry.state !== text) return false;
  entry.state = after;
  return true;
}

const owner = (id: string) => `session:${id}`;

/** Who has reserved a deposit: this session, someone else, or nobody. */
export async function depositHolder(transaction: string, id: string): Promise<'ours' | 'other' | 'none'> {
  if (usesRedis()) {
    const held = await redis(['GET', PAYMENT_PREFIX + transaction]);
    return held === null ? 'none' : held === owner(id) ? 'ours' : 'other';
  }
  prune();
  const held = deposits.get(transaction);
  return !held ? 'none' : held.id === id ? 'ours' : 'other';
}

/**
 * Reserves a deposit under this session's name in one step, before it is sent. That name is what later tells
 * "this session paid it, but storing the session failed" from "this payment bought something else".
 */
export async function claimDeposit(transaction: string, id: string): Promise<'claimed' | 'ours' | 'other'> {
  if (usesRedis()) {
    if ((await redis(['SET', PAYMENT_PREFIX + transaction, owner(id), 'NX', 'EX', String(DEPOSIT_CLAIM_SECONDS)])) === 'OK') return 'claimed';
    return (await depositHolder(transaction, id)) === 'ours' ? 'ours' : 'other';
  }
  const held = await depositHolder(transaction, id);
  if (held !== 'none') return held;
  if (!(await paymentStore().claim(transaction, DEPOSIT_CLAIM_SECONDS))) return (await depositHolder(transaction, id)) === 'ours' ? 'ours' : 'other';
  deposits.set(transaction, { until: Date.now() + DEPOSIT_CLAIM_SECONDS * 1000, id });
  return 'claimed';
}

/** Only for the request that made the claim, and only when the deposit was certainly not sent. */
export async function releaseDeposit(transaction: string): Promise<void> {
  if (usesRedis()) { await redis(['DEL', PAYMENT_PREFIX + transaction]); return; }
  deposits.delete(transaction);
  await paymentStore().release(transaction);
}

export const refundableUntil = (expiresAt: string, now: number) =>
  new Date(Math.max(Date.parse(expiresAt), now) + SESSION_LIMITS.refundWindowSeconds * 1000).toISOString();
