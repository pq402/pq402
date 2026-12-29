import type { SessionLedger, SessionNetwork, SettlementStore, SignedSessionStatement } from '@pq402xyz/sdk';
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

/** Compare and swap for who holds a deposit. An empty text stands for nobody. */
export const HOLDER_SCRIPT = `
if (redis.call('GET', KEYS[1]) or '') ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
return 1`;

type Entry = { until: number; terms: string; state: string };
const shared = globalThis as typeof globalThis & { __pq402Sessions?: Map<string, Entry>; __pq402Deposits?: Map<string, { until: number; text: string }> };
const memory = (shared.__pq402Sessions ??= new Map());
/** Who holds a deposit is in the payment store, as in Redis. This has the same text for deposits of sessions, and when it ends. */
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
/** Left by a refusal that said nothing was paid, with the time. It holds the deposit for nobody. */
const REFUSED = 'session-refused:';
/** Longer than a request can run on pq402.com, so the mark outlives the requests that it has to stop. */
const REFUSED_SECONDS = 300;

/** `text` is what the store holds, or null. A deposit can be reserved only while that is still what it holds. */
export type DepositHolder = { who: 'ours' | 'other' | 'none'; text: string | null; /** When a refusal was given. */ refusedAt: number | null };

/** Who has reserved a deposit: this session, someone else, or nobody. */
export async function depositHolder(transaction: string, id: string): Promise<DepositHolder> {
  let text: unknown;
  if (usesRedis()) {
    text = await redis(['GET', PAYMENT_PREFIX + transaction]);
    if (text !== null && typeof text !== 'string') throw new Error('The store gave an unexpected answer');
  } else {
    text = await (paymentStore() as SettlementStore).claimHolder(transaction);
  }
  const held = text as string | null;
  if (held?.startsWith(REFUSED)) return { who: 'none', text: held, refusedAt: Number(held.slice(REFUSED.length).split(':')[0]) };
  return { who: held === owner(id) ? 'ours' : held === null ? 'none' : 'other', text: held, refusedAt: null };
}

/** In one step: if the store still holds `from` for the deposit, it holds `to` from now on. */
async function swapHolder(transaction: string, from: string | null, to: string, seconds: number): Promise<boolean> {
  if (usesRedis()) return changed(await redis(['EVAL', HOLDER_SCRIPT, '1', PAYMENT_PREFIX + transaction, from ?? '', to, String(seconds)]));
  prune();
  const store = paymentStore() as SettlementStore, entry = { until: Date.now() + seconds * 1000, text: to };
  if (from === null) {
    if (!(await store.claim(transaction, seconds, to))) return false;
    deposits.set(transaction, entry);
    return true;
  }
  if (deposits.get(transaction)?.text !== from) return false;
  // Nothing else runs until the `await`, so this is one step too.
  deposits.set(transaction, entry);
  await Promise.all([store.release(transaction), store.claim(transaction, seconds, to)]);
  return true;
}

/**
 * Reserves a deposit under this session's name in one step, before it is sent. That name is what later tells
 * "this session paid it, but storing the session failed" from "this payment bought something else".
 * `seen` is what the store held when the request began. If a refusal has been given since, this answers `changed`.
 *
 * A claim is never given back. Another request of the same session may have passed as `ours` and be about to send the deposit,
 * and nothing here can tell. The session itself doesn't need it back, because its repeats pass as `ours` too.
 */
export async function claimDeposit(transaction: string, id: string, seen: DepositHolder): Promise<'claimed' | 'ours' | 'other' | 'changed'> {
  if (seen.who === 'none' && (await swapHolder(transaction, seen.text, owner(id), DEPOSIT_CLAIM_SECONDS))) return 'claimed';
  const { who } = await depositHolder(transaction, id);
  return who === 'none' ? 'changed' : who;
}

/**
 * Before a refusal says that nothing was paid. True if nobody has reserved the deposit since `seen`.
 *
 * A request that looked who holds the deposit before this can't reserve it any more, because the store now holds something else.
 * One that looks later compares the time of the refusal with its own start, and stops if it began first. Two kinds can still
 * reserve it: a request that begins after the refusal, even if the client sent it earlier, and one that began just before it on a
 * server whose clock is ahead. The first is what lets the session try again.
 */
export async function refuseDeposit(transaction: string, seen: DepositHolder): Promise<boolean> {
  return seen.who === 'none' && swapHolder(transaction, seen.text, `${REFUSED}${Date.now()}:${crypto.randomUUID()}`, REFUSED_SECONDS);
}

/** When a deposit was reserved, or null if it isn't. */
export async function depositClaimedAt(transaction: string): Promise<number | null> {
  let left: unknown;
  if (usesRedis()) {
    left = await redis(['TTL', PAYMENT_PREFIX + transaction]);
    if (!Number.isInteger(left)) throw new Error('The store gave an unexpected answer');
  } else {
    prune();
    const held = deposits.get(transaction);
    left = held ? (held.until - Date.now()) / 1000 : -2;
  }
  return (left as number) < 0 ? null : Date.now() - (DEPOSIT_CLAIM_SECONDS - (left as number)) * 1000;
}

export const refundableUntil = (expiresAt: string, now: number) =>
  new Date(Math.max(Date.parse(expiresAt), now) + SESSION_LIMITS.refundWindowSeconds * 1000).toISOString();
