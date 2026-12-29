import { RpcError, type EdgenetRpc } from '@pq402xyz/sdk';
import { mainnetRpc, type Rpc } from './exposure';
import { getFacilitator } from './facilitator';
import { Unavailable } from './paid';
import { whole } from './whole';

export const SNAPSHOT_CACHE_MS = 5_000;
/** What Solana answers to getHealth when a node has fallen behind. */
const NODE_UNHEALTHY = -32005;

type Fee = { slot: number; prioritizationFee: number };

/** The nearest-rank percentile of sorted numbers: always one that was seen, never an average of two. */
const rank = (sorted: number[], share: number) => sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)]!;

export function feeStats(fees: Fee[]) {
  const values = fees.map((fee) => fee.prioritizationFee).sort((a, b) => a - b);
  const slots = fees.map((fee) => fee.slot);
  return {
    unit: 'micro-lamports per compute unit',
    meaning: 'One value per slot, as getRecentPrioritizationFees reports it with no accounts named: the lowest priority fee that landed in the block. A typical transaction can pay more.',
    sampledSlots: values.length,
    firstSlot: slots.reduce((a, b) => Math.min(a, b)),
    lastSlot: slots.reduce((a, b) => Math.max(a, b)),
    zerosIncluded: true,
    zeroSlots: values.filter((value) => value === 0).length,
    median: rank(values, 0.5),
    p90: rank(values, 0.9),
    max: values.at(-1)!,
  };
}

async function readMainnet(rpc: Rpc) {
  try {
    const [epoch, fees] = await Promise.all([
      rpc('getEpochInfo', [{ commitment: 'confirmed' }]) as Promise<Record<string, unknown>>,
      rpc('getRecentPrioritizationFees', [[]]) as Promise<Fee[]>,
    ]);
    const { absoluteSlot, blockHeight, epoch: number, slotIndex, slotsInEpoch } = epoch;
    if (!whole(absoluteSlot) || !whole(blockHeight) || !whole(number) || !whole(slotIndex) || !whole(slotsInEpoch) || slotsInEpoch === 0) throw new Error('Unexpected epoch');
    if (!Array.isArray(fees) || fees.length === 0 || !fees.every((fee) => whole(fee?.slot) && whole(fee.prioritizationFee))) throw new Error('Unexpected fees');
    return {
      network: 'solana-mainnet',
      access: 'Read-only · No signature',
      commitment: 'confirmed',
      slot: absoluteSlot,
      blockHeight,
      epoch: { number, slotIndex, slotsInEpoch, slotsRemaining: slotsInEpoch - slotIndex, percentComplete: Math.floor((slotIndex / slotsInEpoch) * 10_000) / 100 },
      priorityFees: feeStats(fees),
    };
  } catch { throw new Unavailable('mainnet_unavailable'); }
}

async function readEdgenet(rpc: EdgenetRpc) {
  try {
    const [health, slot, version] = await Promise.all([
      rpc.getHealth().catch((error: unknown) => { if (error instanceof RpcError && error.code === NODE_UNHEALTHY) return 'behind'; throw error; }),
      rpc.getSlot(),
      rpc.getVersion(),
    ]);
    if (!whole(slot)) throw new Error('Unexpected slot');
    return { network: 'solana-edgenet', label: 'Solana Edgenet · Test SOL', health, slot, solanaCore: version['solana-core'] };
  } catch { throw new Unavailable('edgenet_unavailable'); }
}

type Edgenet = Awaited<ReturnType<typeof readEdgenet>>;
/** `edgenet` is null, and `note` says why, only for a buyer who can do without it. */
export type Snapshot = { readAt: string; sharedForSeconds: number; mainnet: Awaited<ReturnType<typeof readMainnet>>; edgenet: Edgenet | null; note?: string };
export const NO_EDGENET = 'Solana’s test network couldn’t be read, so its fields are missing. The Mainnet data is complete.';
/** How long a buyer who can do without the test network waits for it. */
const EDGENET_MS = 4_000;

async function read(edgenetOptional: boolean): Promise<Snapshot> {
  // When it was asked for, so a slow answer never looks newer than it is.
  const readAt = new Date().toISOString();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const test = readEdgenet(getFacilitator().rpc);
  const late = new Promise<null>((resolve) => { if (edgenetOptional) timer = setTimeout(() => resolve(null), EDGENET_MS); });
  try {
    const [mainnet, edgenet] = await Promise.all([readMainnet(mainnetRpc), edgenetOptional ? Promise.race([test.catch(() => null), late]) : test]);
    return { readAt, sharedForSeconds: SNAPSHOT_CACHE_MS / 1000, mainnet, edgenet, ...(edgenet === null && { note: NO_EDGENET }) };
  } finally { clearTimeout(timer); }
}

type Saved = { until: number; result: Promise<Snapshot> };
/** Kept apart, so that nobody who needs both networks gets a reading of one. */
const saved = new Map<boolean, Saved>();

/** Buyers within a few seconds of each other share one reading. `readAt` says when it was asked for. A failure isn't kept. */
export function snapshot({ edgenetOptional = false } = {}): Promise<Snapshot> {
  const known = saved.get(edgenetOptional);
  if (known && Date.now() < known.until) return known.result;
  const mine: Saved = { until: Infinity, result: read(edgenetOptional) };
  saved.set(edgenetOptional, mine);
  mine.result.then(() => { mine.until = Date.now() + SNAPSHOT_CACHE_MS; }, () => { if (saved.get(edgenetOptional) === mine) saved.delete(edgenetOptional); });
  return mine.result;
}
export const resetSnapshot = () => saved.clear();
