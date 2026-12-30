/** Legacy transactions: building, and reading so strictly that nothing in the bytes goes unnoticed. The page can import this file. */
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { base58, concat, equal, u32, u64 } from './bytes.ts';
import { COMPUTE_BUDGET, type Instruction } from './guard.ts';

export const PACKET = 1232;
export interface Wallet { publicKey: Uint8Array; secretKey: Uint8Array }
export const newWallet = (): Wallet => ed25519.keygen();
export const walletOf = (secretKey: Uint8Array): Wallet => ({ secretKey, publicKey: ed25519.getPublicKey(secretKey) });
const { Point } = ed25519, ORDER = Point.Fn.ORDER, number = (b: Uint8Array): bigint => b.reduceRight((n, x) => n * 256n + BigInt(x), 0n);
/**
 * Like Solana's own check. The library's check ignores points of small order, so it takes signatures that no validator does. Such a
 * transaction would never land and still hold a place here. So R is computed once more and has to be the same 32 bytes.
 */
export const verifies = (signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean => {
  try {
    if (!ed25519.verify(signature, message, publicKey, { zip215: false })) return false;
    const R = signature.slice(0, 32), key = Point.fromBytes(publicKey), k = number(sha512(concat(R, publicKey, message))) % ORDER;
    if (Point.fromBytes(R).isSmallOrder() || key.isSmallOrder()) return false;
    return equal(Point.BASE.multiplyUnsafe(number(signature.slice(32))).add(key.negate().multiplyUnsafe(k)).toBytes(), R);
  } catch { return false; }
};

/** What every sponsored transaction starts with. All three are the server's, and the message has to repeat them exactly. */
export interface Budget { units: number; microLamports: number; dataBytes: number }
export const budgetInstructions = (b: Budget): Instruction[] => [
  concat(Uint8Array.of(2), u32(b.units)), concat(Uint8Array.of(3), u64(BigInt(b.microLamports))), concat(Uint8Array.of(4), u32(b.dataBytes)),
].map((data) => ({ program: COMPUTE_BUDGET, accounts: [], data }));
/** The whole network fee. It doesn't depend on whether the transaction succeeds or how much it computes. */
export const feeOf = (signatures: number, b: Budget): number => signatures * 5_000 + Math.ceil((b.units * b.microLamports) / 1e6);

const short = (n: number): Uint8Array => { const out: number[] = []; for (; n > 127; n >>= 7) out.push((n & 127) | 128); return Uint8Array.of(...out, n); };

export function buildMessage(feePayer: Uint8Array, blockhash: Uint8Array, instructions: Instruction[]): Uint8Array {
  const all = new Map<string, { address: Uint8Array; signer: boolean; writable: boolean }>();
  const add = (address: Uint8Array, signer: boolean, writable: boolean) => {
    const name = base58(address), old = all.get(name);
    all.set(name, { address, signer: signer || (old?.signer ?? false), writable: writable || (old?.writable ?? false) });
  };
  add(feePayer, true, true);
  for (const i of instructions) { for (const a of i.accounts) add(a.address, a.signer, a.writable); add(i.program, false, false); }
  const rank = (a: { signer: boolean; writable: boolean }) => (a.signer ? 0 : 2) + (a.writable ? 0 : 1);
  const keys = [...all.values()].sort((a, b) => (equal(b.address, feePayer) ? 1 : 0) - (equal(a.address, feePayer) ? 1 : 0) || rank(a) - rank(b));
  const count = (n: number) => keys.filter((k) => rank(k) === n).length;
  const at = (address: Uint8Array) => keys.findIndex((k) => equal(k.address, address));
  return concat(
    Uint8Array.of(count(0) + count(1), count(1), count(3)), short(keys.length), ...keys.map((k) => k.address), blockhash, short(instructions.length),
    ...instructions.map((i) => concat(Uint8Array.of(at(i.program)), short(i.accounts.length), Uint8Array.from(i.accounts, (a) => at(a.address)), short(i.data.length), i.data)),
  );
}
export const assemble = (signatures: Uint8Array[], message: Uint8Array): Uint8Array => concat(short(signatures.length), ...signatures, message);
/** Signs for the wallets given. The first signer is the fee payer; without its wallet its place stays empty. */
export function signWith(message: Uint8Array, wallets: Wallet[]): Uint8Array {
  const n = message[0]!;
  const signatures = Array.from({ length: n }, (_, i) => {
    const address = message.slice(4 + 32 * i, 36 + 32 * i), wallet = wallets.find((x) => equal(x.publicKey, address));
    return wallet ? ed25519.sign(message, wallet.secretKey) : new Uint8Array(64);
  });
  return assemble(signatures, message);
}

export interface Parsed {
  signatures: Uint8Array[]; message: Uint8Array; keys: Uint8Array[]; blockhash: Uint8Array;
  isSigner: (index: number) => boolean; isWritable: (index: number) => boolean;
  instructions: { program: number; accounts: number[]; data: Uint8Array }[];
}
/** Null for anything that isn't one plain legacy transaction with every length written the shortest way and no byte left over. */
export function parse(bytes: Uint8Array): Parsed | null {
  if (bytes.length > PACKET) return null;
  let at = 0;
  const stop = (): never => { throw new RangeError(); };
  const take = (n: number) => { if (at + n > bytes.length) stop(); return bytes.slice(at, (at += n)); };
  const byte = () => take(1)[0]!;
  const length = () => { const a = byte(); if (a < 128) return a; const b = byte(); if (b === 0 || b > 127) stop(); return (a & 127) | (b << 7); };
  try {
    const signatures = Array.from({ length: length() }, () => take(64));
    const start = at;
    const [required, readonlySigned, readonlyRest] = [byte(), byte(), byte()]; // a version byte would be 128 or more
    if (required > 127 || required !== signatures.length || required === 0 || readonlySigned >= required) return null;
    const keys = Array.from({ length: length() }, () => take(32));
    if (required + readonlyRest > keys.length || new Set(keys.map(base58)).size !== keys.length) return null;
    const blockhash = take(32);
    const instructions = Array.from({ length: length() }, () => {
      const program = byte(), accounts = [...take(length())], data = take(length());
      if ([program, ...accounts].some((i) => i >= keys.length)) stop();
      return { program, accounts, data };
    });
    if (at !== bytes.length) return null;
    return {
      signatures, message: bytes.slice(start), keys, blockhash, instructions,
      isSigner: (i) => i < required,
      isWritable: (i) => (i < required ? i < required - readonlySigned : i < keys.length - readonlyRest),
    };
  } catch { return null; }
}
