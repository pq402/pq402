import { createHash, randomBytes } from 'node:crypto';
import type Anthropic from '@anthropic-ai/sdk';
import { CHAT_LIMITS, type ChatCall, type MainnetAsset } from './agent-chat-rules';
import { networkOf } from './rate-limit';
import { redis, redisConfig } from './redis';

/** A conversation never leaves the server, so a visitor can't write the model's side of it. */
export interface Conversation {
  /** Only ever added to. A thinking block is valid only in the history that produced it. */
  messages: Anthropic.Beta.BetaMessageParam[];
  /** The model it started with. Its thinking blocks belong to that model. */
  model: string;
  /** Messages from the visitor. */
  sent: number;
  /** Model calls made for the latest one, failed ones included. */
  turns: number;
  /** Calls the browser was given and hasn't answered. */
  pending: ChatCall[];
  /** Calls of the same turn that were never given to the browser, and why. */
  rejected: { id: string; reason: string }[];
  /** What the visitor pays with on Mainnet, fixed by the first message. Absent on the test network. */
  asset?: MainnetAsset;
  /** Mainnet purchases whose payment may still settle. They are never made again here. */
  unsure?: string[];
  /** Mainnet purchases that were declined or failed since the visitor last wrote. */
  unpaid?: string[];
}

const PREFIX = 'pq402:agent-chat:v1:';
const LOCK_MS = 90_000;
const keys = (id: string) => [`${PREFIX}{${id}}:state`, `${PREFIX}{${id}}:lock`] as const;

/** Writes only while the lock is still ours, then lets go of it. */
export const SAVE_SCRIPT = `
if redis.call('GET', KEYS[2]) ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
redis.call('DEL', KEYS[2])
return 1`;
export const UNLOCK_SCRIPT = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('DEL', KEYS[1])
return 1`;
/** Adds an amount if the total stays within the limit. */
export const ADD_SCRIPT = `
local total = tonumber(redis.call('GET', KEYS[1]) or '0')
if total + tonumber(ARGV[1]) > tonumber(ARGV[2]) then return 0 end
redis.call('INCRBY', KEYS[1], ARGV[1])
if redis.call('TTL', KEYS[1]) < 0 then redis.call('EXPIRE', KEYS[1], ARGV[3]) end
return 1`;

const shared = globalThis as typeof globalThis & { __pq402AgentChat?: Map<string, { until: number; value: string }> };
const memory = (shared.__pq402AgentChat ??= new Map());
const read = (key: string) => {
  const now = Date.now();
  for (const [name, { until }] of memory) if (until <= now) memory.delete(name);
  return memory.get(key)?.value ?? null;
};
const write = (key: string, value: string, ms: number) => { memory.set(key, { until: Date.now() + ms, value }); };

/** Memory is only for one local server. */
export const hasStore = () => redisConfig() !== null || !process.env.VERCEL;
function usesRedis(): boolean {
  if (redisConfig()) return true;
  if (process.env.VERCEL) throw new Error('The agent chat needs a shared store');
  return false;
}
function yes(answer: unknown): boolean {
  if (answer !== 0 && answer !== 1) throw new Error('The store gave an unexpected answer');
  return answer === 1;
}

export const newId = () => randomBytes(16).toString('hex');
export const isId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);

/** Null while another request holds the conversation. */
export async function lock(id: string): Promise<string | null> {
  const token = newId();
  const key = keys(id)[1];
  if (usesRedis()) return (await redis(['SET', key, token, 'NX', 'PX', String(LOCK_MS)])) === 'OK' ? token : null;
  if (read(key) !== null) return null;
  write(key, token, LOCK_MS);
  return token;
}
export async function unlock(id: string, token: string): Promise<void> {
  const key = keys(id)[1];
  if (usesRedis()) await redis(['EVAL', UNLOCK_SCRIPT, '1', key, token]);
  else if (read(key) === token) memory.delete(key);
}
export async function load(id: string): Promise<Conversation | null> {
  const text = usesRedis() ? await redis(['GET', keys(id)[0]]) : read(keys(id)[0]);
  if (text === null) return null;
  if (typeof text !== 'string') throw new Error('The store gave an unexpected answer');
  return JSON.parse(text) as Conversation;
}
/** False when the lock was lost, and then nothing is written. */
export async function save(id: string, token: string, conversation: Conversation): Promise<boolean> {
  const [state, held] = keys(id);
  const text = JSON.stringify(conversation);
  if (usesRedis()) return yes(await redis(['EVAL', SAVE_SCRIPT, '2', state, held, token, text, String(CHAT_LIMITS.ttlSeconds)]));
  if (read(held) !== token) return false;
  write(state, text, CHAT_LIMITS.ttlSeconds * 1000);
  memory.delete(held);
  return true;
}

/** Adds to a counter in one step, or changes nothing and says false. */
async function add(key: string, amount: number, limit: number, seconds: number): Promise<boolean> {
  if (usesRedis()) return yes(await redis(['EVAL', ADD_SCRIPT, '1', key, String(amount), String(limit), String(seconds)]));
  const total = Number(read(key) ?? 0);
  if (total + amount > limit) return false;
  memory.set(key, { until: memory.get(key)?.until ?? Date.now() + seconds * 1000, value: String(total + amount) });
  return true;
}

/**
 * A budget is one hash. `spent` is what calls have cost. Each `hold:<id>` is the most a running call can cost, and when it must have ended.
 * A hold that nobody settled by then counts as spent, because the call may have been billed. `late:<id>` remembers it, so a late answer
 * can still correct it. Answers 1 when the hold is taken, 0 when only the calls still running are in the way, and 2 when what was spent is.
 */
export const HOLD_SCRIPT = `
local id, amount, limit, now = ARGV[1], tonumber(ARGV[2]), tonumber(ARGV[3]), tonumber(ARGV[4])
local all = redis.call('HGETALL', KEYS[1])
local spent, held = 0, 0
for i = 1, #all, 2 do
  if all[i] == 'spent' then spent = spent + tonumber(all[i + 1])
  elseif string.sub(all[i], 1, 5) == 'hold:' then
    local size, ends = string.match(all[i + 1], '^(%d+) (%d+)$')
    if tonumber(ends) <= now then
      redis.call('HDEL', KEYS[1], all[i])
      redis.call('HSET', KEYS[1], 'late:' .. string.sub(all[i], 6), size)
      redis.call('HINCRBY', KEYS[1], 'spent', size)
      spent = spent + tonumber(size)
    else held = held + tonumber(size) end
  end
end
if spent + amount > limit then return 2 end
if spent + held + amount > limit then return 0 end
redis.call('HSET', KEYS[1], 'hold:' .. id, ARGV[2] .. ' ' .. ARGV[5])
if redis.call('TTL', KEYS[1]) < 0 then redis.call('EXPIRE', KEYS[1], ARGV[6]) end
return 1`;
/** Replaces a hold with what the call cost. A second time, or without a hold, it changes nothing. */
export const SETTLE_SCRIPT = `
local cost = tonumber(ARGV[2])
if redis.call('HDEL', KEYS[1], 'hold:' .. ARGV[1]) == 0 then
  local counted = redis.call('HGET', KEYS[1], 'late:' .. ARGV[1])
  if not counted then return 0 end
  redis.call('HDEL', KEYS[1], 'late:' .. ARGV[1])
  cost = cost - tonumber(counted)
end
redis.call('HINCRBY', KEYS[1], 'spent', string.format('%.0f', cost))
return 1`;

type Budget = { spent: number; holds: Record<string, { amount: number; ends: number }>; late: Record<string, number> };
const budgetOf = (key: string): Budget => { const text = read(key); return text === null ? { spent: 0, holds: {}, late: {} } : (JSON.parse(text) as Budget); };
const keepBudget = (key: string, budget: Budget, seconds: number) =>
  memory.set(key, { until: memory.get(key)?.until ?? Date.now() + seconds * 1000, value: JSON.stringify(budget) });

export type Held = 'held' | 'busy' | 'used';
/** A call that is about to run: the most it can cost in millionths of a US dollar, and the time by which it has ended. */
export type Hold = { id: string; amount: number; ends: number };

async function hold(key: string, { id, amount, ends }: Hold, limit: number, seconds: number): Promise<Held> {
  const now = Date.now();
  if (usesRedis()) {
    const answer = await redis(['EVAL', HOLD_SCRIPT, '1', key, id, String(amount), String(limit), String(now), String(ends), String(seconds)]);
    if (answer !== 0 && answer !== 1 && answer !== 2) throw new Error('The store gave an unexpected answer');
    return answer === 1 ? 'held' : answer === 0 ? 'busy' : 'used';
  }
  const budget = budgetOf(key);
  let held = 0;
  for (const [name, one] of Object.entries(budget.holds)) {
    if (one.ends > now) { held += one.amount; continue; }
    delete budget.holds[name];
    budget.late[name] = one.amount;
    budget.spent += one.amount;
  }
  const answer = budget.spent + amount > limit ? 'used' : budget.spent + held + amount > limit ? 'busy' : 'held';
  if (answer === 'held') budget.holds[id] = { amount, ends };
  keepBudget(key, budget, seconds);
  return answer;
}
async function settle(key: string, id: string, cost: number, seconds: number): Promise<void> {
  if (usesRedis()) { yes(await redis(['EVAL', SETTLE_SCRIPT, '1', key, id, String(cost)])); return; }
  const budget = budgetOf(key), open = budget.holds[id], late = budget.late[id];
  if (!open && late === undefined) return;
  budget.spent += open ? cost : cost - late!;
  delete budget.holds[id];
  delete budget.late[id];
  keepBudget(key, budget, seconds);
}

const DAY_SECONDS = 86_400;
/** By UTC day. */
const dayKey = (day: string) => `${PREFIX}budget:${day}`;
/** Spent and held together never pass the cap. Calls that the model's server failed are counted at an estimate, so the bill can be higher. */
export const holdDay = (day: string, call: Hold, cap: number) => hold(dayKey(day), call, cap, 2 * DAY_SECONDS);
export const settleDay = (day: string, id: string, cost: number) => settle(dayKey(day), id, cost, 2 * DAY_SECONDS);
/** What the day's calls have cost, without those still running. */
export async function spentOn(day: string): Promise<number> {
  if (!usesRedis()) return budgetOf(dayKey(day)).spent;
  const spent = Number((await redis(['HGET', dayKey(day), 'spent'])) ?? 0);
  if (!Number.isFinite(spent)) throw new Error('The store gave an unexpected answer');
  return spent;
}

/** An address is kept only as this hash. A whole IPv6 /64 network counts as one visitor. */
const visitorName = (ip: string) => createHash('sha256').update(`pq402-agent-chat:${networkOf(ip)}`).digest('hex').slice(0, 32);
export const VISITOR_MESSAGES_PER_HOUR = 30;
const messagesKey = (ip: string) => `${PREFIX}visitor:${visitorName(ip)}`;
/** Counts messages, not what they cost: `holdVisitor` does that. Kept for an hour. */
export const countVisitor = (ip: string) => add(messagesKey(ip), 1, VISITOR_MESSAGES_PER_HOUR, 3600);
/** For a message that never reached the model because the chat was busy. */
export const uncountVisitor = (ip: string) => add(messagesKey(ip), -1, VISITOR_MESSAGES_PER_HOUR, 3600);

/** A few minutes past a day, so a call that runs over midnight can still be corrected. */
const VISITOR_SECONDS = DAY_SECONDS + 300;
const visitorKey = (day: string, ip: string) => `${PREFIX}visitor-budget:${day}:${visitorName(ip)}`;
/**
 * Takes a call if what the visitor has spent, with the most that every call still running can cost, is below the cap.
 * The new call isn't measured against the cap itself, so a small cap never refuses a first call. Only the last call can go over.
 */
export const holdVisitor = (day: string, ip: string, call: Hold, cap: number) => hold(visitorKey(day, ip), call, cap - 1 + call.amount, VISITOR_SECONDS);
export const settleVisitor = (day: string, ip: string, id: string, cost: number) => settle(visitorKey(day, ip), id, cost, VISITOR_SECONDS);
export const resetChatMemory = () => memory.clear();
