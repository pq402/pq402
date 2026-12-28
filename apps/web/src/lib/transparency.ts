import { tokenConfig, walletConfig } from '@/config/token';
import { mainnetRpc } from './exposure';
import { redis } from './redis';
import { advance, emptyState, type ReserveEvent, type ReserveState } from './reserve';

/** Public wallet figures for /network and /buybacks. The wallets come from the environment, never from a request. */
export type Treasury = { status: 'not_set' } | { status: 'ok'; wallets: { name: 'treasury' | 'reserve'; address: string; lamports: number }[]; updatedAt: string };
export type Buybacks = { status: 'not_set' } | {
  status: 'ok'; reserve: string; mint: string; decimals: number; complete: boolean; updatedAt: string;
  received: string; bought: string; burned: string; events: ReserveEvent[];
};

const CACHE_MS = 60_000;
/** One read per minute per server, shared by everyone who asks while it runs. Failures are retried sooner. */
function cached<T>(load: () => Promise<T>): () => Promise<T> {
  let entry: { until: number; value: Promise<T> } | null = null;
  return () => {
    if (entry && Date.now() < entry.until) return entry.value;
    const mine = { until: Date.now() + CACHE_MS, value: load() };
    mine.value.catch(() => { mine.until = Date.now() + 10_000; });
    entry = mine;
    return mine.value;
  };
}

export const getTreasury = cached<Treasury>(async () => {
  const config = walletConfig();
  const set = (['treasury', 'reserve'] as const).flatMap((name) => (config[name] ? [{ name, address: config[name] }] : []));
  if (!set.length) return { status: 'not_set' };
  const wallets = await Promise.all(set.map(async (wallet) => {
    const { value } = (await mainnetRpc('getBalance', [wallet.address, { commitment: 'finalized' }])) as { value: number };
    return { ...wallet, lamports: value };
  }));
  return { status: 'ok', wallets, updatedAt: new Date().toISOString() };
});

let latest: { key: string; state: ReserveState } | null = null;
export const getBuybacks = cached<Buybacks>(async () => {
  const reserve = walletConfig().reserve, mint = tokenConfig().address;
  if (!reserve || !mint) return { status: 'not_set' };
  const key = `pq402:reserve:v1:${reserve}:${mint}`;
  // Keeps running totals between servers.
  const saved = parseState(await redis(['GET', key]).catch(() => null));
  const known = latest?.key === key ? latest.state : null;
  const start = [saved, known].filter((s) => s !== null).sort((a, b) => b.processed - a.processed)[0] ?? emptyState();
  const [supply, { state, complete }] = await Promise.all([
    mainnetRpc('getTokenSupply', [mint, { commitment: 'finalized' }]) as Promise<{ value: { decimals: number } }>,
    advance(start, reserve, mint, mainnetRpc),
  ]);
  latest = { key, state };
  if (state.processed > (saved?.processed ?? 0)) await redis(['SET', key, JSON.stringify(state)]).catch(() => null);
  return {
    status: 'ok', reserve, mint, decimals: supply.value.decimals, complete, updatedAt: new Date().toISOString(),
    received: state.received, bought: state.bought, burned: state.burned, events: state.events,
  };
});

function parseState(value: unknown): ReserveState | null {
  if (typeof value !== 'string') return null;
  try { const state = JSON.parse(value) as ReserveState; return state.version === 1 ? state : null; } catch { return null; }
}
