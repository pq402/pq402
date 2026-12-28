import { requiredFeeLamports, type EdgenetRpc } from '@pq402xyz/sdk';
import type { Endpoint, EndpointInput } from './agent-policy-rules';
import { audit } from './paid-audit';
import { snapshot } from './paid-snapshot';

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
const epochInfo = (rpc: EdgenetRpc) => rpc.call<EpochInfo>('getEpochInfo', [{ commitment: 'confirmed' }]);
