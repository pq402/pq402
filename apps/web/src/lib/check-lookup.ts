import { after } from 'next/server';
import { fromMemory, fromRedis, isComplete, shared, sharedRpc, toMemory, toRedis } from './check-cache';
import { checkExposure, mainnetRpc, type Exposure } from './exposure';
import { checkTotalLimiter } from './rate-limit';

const rpc = sharedRpc(mainnetRpc);
export type Busy = { retryAfterSeconds: number };

/** Redis, then Mainnet. Identical lookups that overlap share one answer and count once against the total limit. */
const load = shared(async (address: string, history: boolean): Promise<Exposure | Busy> => {
  const saved = await fromRedis(address);
  if (saved) {
    toMemory(saved);
    return saved;
  }
  const all = checkTotalLimiter.check('all');
  if (!all.allowed) return { retryAfterSeconds: all.retryAfterSeconds };
  const result = await checkExposure(address, rpc, history);
  toMemory(result);
  if (isComplete(result)) {
    const save = () => toRedis(result);
    // Runs once the response is sent, and keeps a serverless instance alive until the write is done.
    try { after(save); } catch { await save(); }
  }
  return result;
});

/** What /check and its social card both show. The caller limits each visitor first. */
export async function lookupExposure(address: string, history: boolean): Promise<Exposure | Busy> {
  return fromMemory(address, history) ?? load(address, history);
}
