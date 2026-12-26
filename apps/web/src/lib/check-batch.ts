import { base58Decode, isOnCurve } from '@pq402xyz/sdk';
import { reasons } from '@/content/check';
import { BATCH_LIMIT } from './check-input';
import { kindOf, parseAddress, verdictOf, type Account, type Chain, type Exposure, type Rpc, type Verdict } from './exposure';
import { gradeOf, RUBRIC_REF, type Grade } from './risk-grade';

/** Room for 25 addresses with generous spacing. */
export const BATCH_BYTES = 16_384;
const SOURCE = 'Solana Mainnet accounts, confirmed commitment';
const PARALLEL = 5;
/** With the 14 seconds that the account read may take, this stays inside the route's 30. */
export const HISTORY_BUDGET_MS = 12_000;

export type BatchRow = {
  address: string;
  verdict: Verdict;
  grade: Grade | null;
  reasons: { term: string; detail: string }[];
  /** Both null when Mainnet's record couldn't be read. */
  lamports: number | null;
  kind: Chain['kind'] | null;
};
export type BatchResult = {
  /** In input order, without repeats. */
  results: BatchRow[];
  totals: {
    addresses: number;
    grades: Record<Grade, number>;
    ungraded: number;
    /** Addresses whose verdict or balance couldn't be read. */
    unread: number;
    exposed: number;
    /** SOL on exposed keys only. Accounts that a program controls don't count. */
    exposedLamports: number;
    /** False when `unread` isn't 0, so every other total may be too low. */
    complete: boolean;
  };
  /** Positions in the request, counted from 1. */
  duplicates: { position: number; sameAs: number }[];
  checkedAt: string;
  source: string;
  rubric: { version: number; url: string };
};

export type BatchRefusal =
  | { error: 'addresses_required' }
  | { error: 'too_many_addresses'; max: number; received: number }
  | { error: 'invalid_addresses'; positions: number[] };
type Batch = { addresses: string[]; duplicates: BatchResult['duplicates'] };

/** Positions count from 1. A refused value is never repeated, in case it's a secret. */
export function parseBatch(body: unknown): Batch | BatchRefusal {
  const list = (body as { addresses?: unknown } | null)?.addresses;
  if (!Array.isArray(list) || !list.length) return { error: 'addresses_required' };
  if (list.length > BATCH_LIMIT) return { error: 'too_many_addresses', max: BATCH_LIMIT, received: list.length };
  const parsed = list.map(parseAddress);
  const positions = parsed.flatMap((address, i) => (address ? [] : [i + 1]));
  if (positions.length) return { error: 'invalid_addresses', positions };
  const first = new Map<string, number>(), duplicates: Batch['duplicates'] = [];
  (parsed as string[]).forEach((address, i) => {
    const sameAs = first.get(address);
    if (sameAs) duplicates.push({ position: i + 1, sameAs });
    else first.set(address, i + 1);
  });
  return { addresses: [...first.keys()], duplicates };
}

/** What a batch counts as, in single checks. One of those reads Mainnet up to 7 times, and a batch once, plus once for each address without an account. */
export const batchCost = (addresses: number) => Math.ceil((1 + addresses) / 7);

/** One read for every account, then one more for each address that has none, because only its history can tell unused from emptied. */
export async function checkBatch({ addresses, duplicates }: Batch, rpc: Rpc): Promise<BatchResult> {
  const kinds = await readAccounts(addresses, rpc);
  const onCurve = addresses.map((address) => isOnCurve(base58Decode(address)));
  const used = await readUsed(addresses.filter((_, i) => onCurve[i] && kinds[i]?.kind === 'none'), rpc);
  const checkedAt = new Date().toISOString();

  const results = addresses.map((address, i): BatchRow => {
    const chain = kinds[i] ?? null;
    const result: Exposure = { address, verdict: verdictOf(onCurve[i]!, chain && chain.kind, used.get(address) ?? null), chain, checkedAt };
    return { address, verdict: result.verdict, grade: gradeOf(result), reasons: reasons(result).map(([term, detail]) => ({ term, detail })), lamports: chain && chain.lamports, kind: chain && chain.kind };
  });
  return { results, totals: totalsOf(results), duplicates, checkedAt, source: SOURCE, rubric: { ...RUBRIC_REF } };
}

export function totalsOf(results: BatchRow[]): BatchResult['totals'] {
  const grades: Record<Grade, number> = { A: 0, B: 0, C: 0, D: 0, E: 0, F: 0 };
  let ungraded = 0, unread = 0, exposed = 0, exposedLamports = 0;
  for (const { verdict, grade, lamports } of results) {
    if (grade) grades[grade]++; else ungraded++;
    if (verdict === 'unconfirmed' || lamports === null) unread++;
    if (verdict === 'exposed') { exposed++; exposedLamports += lamports ?? 0; }
  }
  return { addresses: results.length, grades, ungraded, unread, exposed, exposedLamports, complete: unread === 0 };
}

/** One byte of data for each account: a program or a large account could otherwise make the answer many megabytes. */
async function readAccounts(addresses: string[], rpc: Rpc): Promise<(Chain | null)[]> {
  const answer = await rpc('getMultipleAccounts', [addresses, { encoding: 'base64', dataSlice: { offset: TYPE_AT, length: 1 }, commitment: 'confirmed' }]).catch(() => null);
  const value = (answer as { value?: unknown } | null)?.value;
  // An answer of another length can't be matched to the addresses.
  if (!Array.isArray(value) || value.length !== addresses.length) return addresses.map(() => null);
  return value.map((account) => {
    if (account === null) return { lamports: 0, kind: 'none', history: null };
    return isAccount(account) ? { lamports: account.lamports, kind: kindOf({ ...account, data: isMint(account) && { parsed: { type: 'mint' } } }), history: null } : null;
  });
}

type Sliced = Account & { space?: unknown };
function isAccount(value: unknown): value is Sliced {
  const { lamports, owner, executable } = (value ?? {}) as Partial<Sliced>;
  return typeof lamports === 'number' && Number.isFinite(lamports) && lamports >= 0 && typeof owner === 'string' && typeof executable === 'boolean';
}

/** In both token programs a plain mint has 82 bytes. A Token-2022 mint with extensions says so in byte 165. A multisig, 355 bytes, has no such byte. */
const TYPE_AT = 165, MINT_BYTES = 82, MULTISIG_BYTES = 355;
function isMint({ space, data }: Sliced): boolean {
  if (space === MINT_BYTES) return true;
  const byte = Array.isArray(data) && typeof data[0] === 'string' ? Buffer.from(data[0], 'base64')[0] : undefined;
  return space !== MULTISIG_BYTES && byte === 1;
}

/** Has any transaction named the address? One that fails or runs out of time is left out, so it stays unconfirmed. */
async function readUsed(addresses: string[], rpc: Rpc): Promise<Map<string, boolean>> {
  const used = new Map<string, boolean>(), queue = [...addresses];
  if (!queue.length) return used;
  let late = false, timer: ReturnType<typeof setTimeout> | undefined;
  const worker = async () => {
    for (let address = queue.shift(); address && !late; address = queue.shift()) {
      const list = await rpc('getSignaturesForAddress', [address, { limit: 1, commitment: 'confirmed' }]).catch(() => null);
      if (Array.isArray(list) && !late) used.set(address, list.length > 0);
    }
  };
  const deadline = new Promise<void>((resolve) => { timer = setTimeout(() => { late = true; resolve(); }, HISTORY_BUDGET_MS); });
  try { await Promise.race([Promise.all(Array.from({ length: PARALLEL }, worker)), deadline]); } finally { clearTimeout(timer); }
  return used;
}
