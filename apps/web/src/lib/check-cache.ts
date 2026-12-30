import { createHmac, randomBytes } from 'node:crypto';
import type { Chain, Exposure, Rpc, Verdict } from './exposure';
import { redis, redisConfig } from './redis';

/**
 * Wallet check results, kept for five minutes from the time they were read.
 *
 * Neither memory, which is per server, nor Redis, which is shared, keeps an address: the key is an HMAC under
 * a server secret, and the value leaves the address out. Redis is optional, so every failure here is just a miss.
 */
const TTL_MS = 300_000, QUICK_MS = 30_000, MAX = 500;
const REDIS_TIMEOUT_MS = 500, REDIS_PAUSE_MS = 10_000;

type Saved = Omit<Exposure, 'address'>;
const complete = new Map<string, Saved>();
const quick = new Map<string, Saved>();
const memorySecret = randomBytes(32);
const hash = (secret: string | Buffer, address: string) => createHmac('sha256', secret).update(address).digest('hex');
let redisPausedUntil = 0;

const fresh = (result: Saved, ttl: number) => { const age = Date.now() - Date.parse(result.checkedAt); return age < ttl && age > -5_000; };

/** History was read, and so was at least one of the transactions sampled from it. An unread backup key is asked for again. */
export function isComplete({ chain, backupKey }: Saved): boolean {
  return Boolean(backupKey !== 'unread' && chain?.history && (chain.history.read > 0 || chain.history.transactions === 0));
}

/** A complete result suits every request. A quick one, without history, only suits a request that asked for that. */
export function fromMemory(address: string, history: boolean): Exposure | null {
  const key = hash(memorySecret, address);
  const full = complete.get(key);
  if (full && fresh(full, TTL_MS)) return { address, ...full };
  const part = history ? undefined : quick.get(key);
  return part && fresh(part, QUICK_MS) ? { address, ...part } : null;
}

export function toMemory({ address, ...saved }: Exposure): void {
  const map = isComplete(saved) ? complete : saved.chain && !saved.chain.history && saved.backupKey !== 'unread' ? quick : null;
  if (!map) return;
  const key = hash(memorySecret, address);
  map.delete(key);
  map.set(key, saved);
  if (map.size > MAX) map.delete(map.keys().next().value as string);
}

function keyFor(address: string): string | null {
  const config = redisConfig();
  return config && `pq402:check:v3:${hash(config.token, address)}`;
}

/** After a failure Redis is left alone for a few seconds, so an outage doesn't slow every check. */
async function ask(command: string[]): Promise<unknown> {
  if (Date.now() < redisPausedUntil) return null;
  try { return await redis(command, REDIS_TIMEOUT_MS); } catch { redisPausedUntil = Date.now() + REDIS_PAUSE_MS; return null; }
}

export const fromRedis = shared(async (address: string): Promise<Exposure | null> => {
  const key = keyFor(address);
  return key ? parse(await ask(['GET', key]), address) : null;
});

export async function toRedis(result: Exposure): Promise<void> {
  const key = keyFor(result.address);
  if (!key || !isComplete(result)) return;
  const { verdict, chain, backupKey, checkedAt } = result;
  await ask(['SET', key, JSON.stringify({ verdict, chain, backupKey, checkedAt }), 'EX', String(TTL_MS / 1000)]);
}

const VERDICTS: readonly Verdict[] = ['exposed', 'unused', 'no_key', 'not_wallet', 'unconfirmed'];
const KINDS: readonly Chain['kind'][] = ['wallet', 'program', 'token account', 'token mint', 'stake account', 'program account', 'none'];
const BACKUP: readonly unknown[] = ['registered', 'none', 'not_open', null] satisfies Exposure['backupKey'][];
const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

const isTime = (value: unknown) => typeof value === 'string' && new Date(value).toISOString() === value;

/** Rebuilds the result from checked fields only. Anything unexpected, partial or old is a miss. */
function parse(value: unknown, address: string): Exposure | null {
  if (typeof value !== 'string') return null;
  try {
    const { verdict, chain, backupKey, checkedAt } = JSON.parse(value) as Exposure;
    const { lamports, kind, history } = chain!;
    const { transactions, capped, signed, read, oldestAt, newestAt } = history!;
    if (!VERDICTS.includes(verdict) || !KINDS.includes(kind) || !BACKUP.includes(backupKey)) return null;
    // Lamports can pass 2^53, where JSON has already rounded them.
    if (typeof lamports !== 'number' || !Number.isFinite(lamports) || lamports < 0) return null;
    if (!count(transactions) || !count(read) || read > transactions) return null;
    if (typeof capped !== 'boolean' || (signed !== null && typeof signed !== 'boolean')) return null;
    if (!isTime(checkedAt) || (oldestAt !== null && !isTime(oldestAt)) || (newestAt !== null && !isTime(newestAt))) return null;
    const result: Exposure = { address, verdict, chain: { lamports, kind, history: { transactions, capped, signed, read, oldestAt, newestAt } }, backupKey, checkedAt };
    return isComplete(result) && fresh(result, TTL_MS) ? result : null;
  } catch { return null; }
}

/** Callers that ask the same thing while it is being answered get the same answer. */
export function shared<A extends unknown[], T>(load: (...args: A) => Promise<T>): (...args: A) => Promise<T> {
  const running = new Map<string, Promise<T>>();
  return (...args) => {
    const key = JSON.stringify(args);
    const known = running.get(key);
    if (known) return known;
    const mine = load(...args).finally(() => running.delete(key));
    running.set(key, mine);
    return mine;
  };
}

/** The quick and the full request for one address arrive together, and both read the account. */
export const sharedRpc = (rpc: Rpc): Rpc => shared(rpc);
