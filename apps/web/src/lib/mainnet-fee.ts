/**
 * The most that a Mainnet payment may spend on its priority fee, checked by the browser after the wallet has signed and by the
 * server before it sends. Wallets may change the fee, and it is burned or goes to validators, so a wrong one is money lost.
 * No SDK import here: the browser loads the SDK only when a payment starts.
 */
export const MAX_PRIORITY_FEE_LAMPORTS = 1_000_000n;

const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111';
const SYSTEM = '11111111111111111111111111111111';
/** What Solana assumes when a transaction sets no limit: so much for each instruction, less for a program built into the validator. */
const UNITS_PER_INSTRUCTION = 200_000n;
const UNITS_PER_BUILTIN = 3_000n;
const MAX_UNITS = 1_400_000n;
const MICRO = 1_000_000n;

export type WireInstruction = { program: string | undefined; accounts: (string | undefined)[]; data: Uint8Array };

/** The instructions of a serialized legacy transaction. Throws if it can't be read to its last byte. */
export function readInstructions(wire: Uint8Array, base58Encode: (bytes: Uint8Array) => string): WireInstruction[] {
  let at = 0;
  const take = (length: number) => { if (at + length > wire.length) throw new Error('Cut short'); at += length; return wire.subarray(at - length, at); };
  const byte = () => take(1)[0]!;
  const count = () => { const low = byte(); return low < 0x80 ? low : (low & 0x7f) | (byte() << 7); };
  take(64 * count());
  // The first bit marks a versioned message, which can name accounts that aren't in it.
  if (take(3)[0]! >= 0x80) throw new Error('Not a legacy transaction');
  const keys = Array.from({ length: count() }, () => base58Encode(take(32)));
  take(32);
  const instructions = Array.from({ length: count() }, () => ({ program: keys[byte()], accounts: [...take(count())].map((index) => keys[index]), data: take(count()) }));
  if (at !== wire.length) throw new Error('Leftover bytes');
  return instructions;
}

/** The length of each kind of ComputeBudget instruction: heap size, unit limit, unit price and size of the loaded accounts. */
const LENGTHS = new Map([[1, 5], [2, 5], [3, 9], [4, 5]]);

/** In lamports, rounded up as Solana does. Null if a ComputeBudget instruction is malformed or there are two of a kind. */
function priorityFee(instructions: WireInstruction[]): bigint | null {
  const found = new Map<number, bigint>();
  let assumed = 0n;
  for (const { program, accounts, data } of instructions) {
    assumed += program === COMPUTE_BUDGET || program === SYSTEM ? UNITS_PER_BUILTIN : UNITS_PER_INSTRUCTION;
    if (program !== COMPUTE_BUDGET) continue;
    const kind = data[0] ?? 0;
    if (accounts.length > 0 || data.length !== LENGTHS.get(kind) || found.has(kind)) return null;
    found.set(kind, data.slice(1).reduceRight((value, part) => (value << 8n) | BigInt(part), 0n));
  }
  const units = found.get(2) ?? assumed;
  return ((found.get(3) ?? 0n) * (units < MAX_UNITS ? units : MAX_UNITS) + MICRO - 1n) / MICRO;
}

/** Anything but `ok` must not be sent. `invalid` is a transaction whose fee can't be told for certain. */
export function checkPriorityFee(wire: Uint8Array, base58Encode: (bytes: Uint8Array) => string): 'ok' | 'too_high' | 'invalid' {
  try {
    const fee = priorityFee(readInstructions(wire, base58Encode));
    return fee === null ? 'invalid' : fee > MAX_PRIORITY_FEE_LAMPORTS ? 'too_high' : 'ok';
  } catch { return 'invalid'; }
}
