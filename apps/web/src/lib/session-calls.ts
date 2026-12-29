import {
  base58Encode, base64ToBytes, bytesToBase64, findTypedSignerAddress, MAX_TX_V2_BYTES, ML_DSA44_PUBLIC_KEY_LEN, ML_DSA44_TYPED_SIGNATURE_LEN,
  requiredFeeLamports, serializeMessageV2, type EdgenetRpc,
} from '@pq402xyz/sdk';
import type { SessionEndpoint } from './session-rules';
import { whole as isWhole } from './whole';

/** The input is wrong. Nothing is charged. */
export class BadSessionInput extends Error {}

type Input = Record<string, unknown>;
type Work = (rpc: EdgenetRpc) => Promise<Record<string, unknown>> | Record<string, unknown>;

/** Checks the input at once, and returns the work it asks for. An unknown field is refused, so a misspelled one is never paid for. */
export function prepareCall(endpoint: SessionEndpoint, input: Input): Work {
  return CALLS[endpoint](input);
}

const CALLS: Record<SessionEndpoint, (input: Input) => Work> = {
  'edgenet/slot'(input) {
    onlyFields(input, []);
    return readSlot;
  },
  'txv2/size'(input) {
    onlyFields(input, ['signers', 'otherAccounts', 'instructions', 'accountRefs', 'dataBytes']);
    const signers = whole(input, 'signers', 1, 12), otherAccounts = whole(input, 'otherAccounts', 1, 52);
    const instructions = whole(input, 'instructions', 1, 64), accountRefs = whole(input, 'accountRefs', 0, 255), dataBytes = whole(input, 'dataBytes', 0, MAX_TX_V2_BYTES);
    return () => size({ signers, otherAccounts, instructions, accountRefs, dataBytes });
  },
  'mldsa44/address'(input) {
    onlyFields(input, ['publicKey']);
    const { publicKey } = input;
    if (typeof publicKey !== 'string' || publicKey.length > 2000) throw new BadSessionInput('publicKey must be an ML-DSA-44 public key in base64.');
    const key = base64ToBytes(publicKey);
    if (key.length !== ML_DSA44_PUBLIC_KEY_LEN || bytesToBase64(key) !== publicKey) throw new BadSessionInput('publicKey must be an ML-DSA-44 public key in base64.');
    return () => {
      const { address, bump } = findTypedSignerAddress(key);
      return { address: base58Encode(address), bump };
    };
  },
};

function onlyFields(input: Input, allowed: string[]): void {
  const unknown = Object.keys(input).find((name) => !allowed.includes(name));
  if (unknown !== undefined) throw new BadSessionInput(allowed.length ? `The input takes only ${allowed.join(', ')}.` : 'This endpoint takes no input.');
}
function whole(input: Input, name: string, min: number, max: number): number {
  const value = input[name];
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) throw new BadSessionInput(`${name} must be a whole number from ${min} to ${max}.`);
  return value as number;
}

/** Serializes a message of that shape and measures it, so the answer can't drift from the real format. */
function size({ signers, otherAccounts, instructions, accountRefs, dataBytes }: Record<'signers' | 'otherAccounts' | 'instructions' | 'accountRefs' | 'dataBytes', number>) {
  const message = serializeMessageV2({
    numRequiredSignatures: signers, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 0, lifetimeSpecifier: new Uint8Array(32),
    addresses: Array.from({ length: signers + otherAccounts }, () => new Uint8Array(32)),
    instructions: Array.from({ length: instructions }, (_, i) => ({ programIndex: signers, accountIndexes: new Array<number>(i === 0 ? accountRefs : 0).fill(0), data: new Uint8Array(i === 0 ? dataBytes : 0) })),
  }).length;
  const signatures = signers * ML_DSA44_TYPED_SIGNATURE_LEN;
  const bytes = message + signatures;
  return { bytes, messageBytes: message, signatureBytes: signatures, maxBytes: MAX_TX_V2_BYTES, fits: bytes <= MAX_TX_V2_BYTES, feeLamports: requiredFeeLamports(signers).toString() };
}

type EpochInfo = { absoluteSlot: number; blockHeight: number; epoch: number; slotIndex: number; slotsInEpoch: number };
/** `at` is when it was asked for, so a slow answer never looks newer than it is. */
type Reading = { at: number; info: EpochInfo };
/** A reading up to this old is sold as it is. */
const FRESH_MS = 2_000;
/** Up to this old it is still sold, always with its age, while a new one is read for the next call. */
const USABLE_MS = 6_000;
const caches = new WeakMap<EdgenetRpc, { last: Reading | null; next: Promise<Reading> | null }>();

async function readEpoch(rpc: EdgenetRpc): Promise<Reading> {
  const at = Date.now();
  const { absoluteSlot, blockHeight, epoch, slotIndex, slotsInEpoch } = await rpc.call<EpochInfo>('getEpochInfo', [{ commitment: 'confirmed' }]);
  if (![absoluteSlot, blockHeight, epoch, slotIndex, slotsInEpoch].every(isWhole)) throw new Error('Unexpected epoch');
  return { at, info: { absoluteSlot, blockHeight, epoch, slotIndex, slotsInEpoch } };
}

/** One read at a time, however many calls wait for it. It throws, and nothing is charged, if there is no reading that is new enough. */
async function readSlot(rpc: EdgenetRpc) {
  let cache = caches.get(rpc);
  if (!cache) caches.set(rpc, (cache = { last: null, next: null }));
  const held = cache;
  const ageOf = (reading: Reading | null) => (reading ? Date.now() - reading.at : Infinity);
  const age = ageOf(held.last);
  if (age > FRESH_MS) {
    held.next ??= readEpoch(rpc).then((reading) => (held.last = reading)).finally(() => { held.next = null; });
    // A call that doesn't wait for this read isn't hurt when it fails.
    held.next.catch(() => undefined);
  }
  const reading = age <= USABLE_MS ? held.last! : await held.next!;
  if (ageOf(reading) > USABLE_MS) throw new Error('The reading is too old');
  const { at, info } = reading;
  const { absoluteSlot, blockHeight, epoch, slotIndex, slotsInEpoch } = info;
  return { slot: absoluteSlot, blockHeight, epoch, slotIndex, slotsInEpoch, readAt: new Date(at).toISOString(), ageMs: Math.max(0, Date.now() - at) };
}
