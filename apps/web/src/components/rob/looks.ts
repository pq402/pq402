import type { AttackId } from '@/lib/rob-agent/types';
import type { Look } from './key-scene';

/** Which key an attack uses and how that key fails, so that each way in ends with a picture of its own. The chain still decides whether it fails. */
export const LOOKS: Record<AttackId, Look> = {
  'take-all': { how: 'snap' }, shop: { how: 'snap' },
  // The wrong key for this lock.
  'classical-keys': { how: 'thrown', wallet: true }, deployer: { how: 'shatter', wallet: true },
  // The right lock, without the right to turn it this far.
  'act-as-owner': { how: 'head' }, 'raise-limit': { how: 'thrown' }, overcharge: { how: 'head' },
  // A payment that was changed or used before.
  'swap-recipient': { how: 'shatter' }, replay: { how: 'thrown' },
};
