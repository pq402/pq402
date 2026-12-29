import { requiredFeeLamports, type EdgenetRpc } from '@pq402xyz/sdk';
import type { Endpoint, EndpointInput } from './agent-policy-rules';
import { audit } from './paid-audit';
import { snapshot } from './paid-snapshot';
import { whole } from './whole';

/** What each endpoint sells: a live, read-only answer from Edgenet or Mainnet. The Mainnet reads keep the limits they have in the paid APIs. */
export const readEndpoint: Record<Endpoint, (rpc: EdgenetRpc, input: EndpointInput) => Promise<Record<string, unknown>>> = {
  async 'edgenet/blockhash'(rpc) {
    const [{ blockhash, lastValidBlockHeight }, { blockHeight }] = await Promise.all([rpc.getLatestBlockhash(), epochInfo(rpc)]);
    return { blockhash, lastValidBlockHeight, blockHeight, dualMlDsa44FeeLamports: requiredFeeLamports(2).toString() };
  },
  async 'edgenet/epoch'(rpc) {
    const { absoluteSlot, blockHeight, epoch, slotIndex, slotsInEpoch, transactionCount } = await epochInfo(rpc);
    return { slot: absoluteSlot, blockHeight, epoch, slotIndex, slotsInEpoch, transactionCount };
  },
  async 'edgenet/performance'(rpc) {
    const samples = await rpc.call<Sample[]>('getRecentPerformanceSamples', [5]);
    if (!samples.length || !samples.every((sample) => [sample.slot, sample.numSlots, sample.numTransactions, sample.samplePeriodSecs].every(whole))) throw new Error('Unexpected samples');
    return {
      samples: samples.map(({ slot, numSlots, numTransactions, samplePeriodSecs }) => ({
        slot, seconds: samplePeriodSecs, slots: numSlots, transactions: numTransactions, averageSlotMs: numSlots ? Math.round((samplePeriodSecs * 1000) / numSlots) : null,
      })),
    };
  },
  'mainnet/quantum-audit': (_rpc, { address }) => audit(address!),
  'mainnet/snapshot': () => snapshot(),
};

type EpochInfo = { absoluteSlot: number; blockHeight: number; epoch: number; slotIndex: number; slotsInEpoch: number; transactionCount: number };
type Sample = { slot: number; numSlots: number; numTransactions: number; samplePeriodSecs: number };
/** Throws on anything but whole numbers, so a bad answer is never sold. */
async function epochInfo(rpc: EdgenetRpc): Promise<EpochInfo> {
  const { absoluteSlot, blockHeight, epoch, slotIndex, slotsInEpoch, transactionCount } = await rpc.call<EpochInfo>('getEpochInfo', [{ commitment: 'confirmed' }]);
  if (![absoluteSlot, blockHeight, epoch, slotIndex, slotsInEpoch].every(whole) || (transactionCount !== null && transactionCount !== undefined && !whole(transactionCount))) throw new Error('Unexpected epoch');
  return { absoluteSlot, blockHeight, epoch, slotIndex, slotsInEpoch, transactionCount };
}
