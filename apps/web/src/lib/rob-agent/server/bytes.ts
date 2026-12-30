/** Small byte helpers without Node's Buffer, so that the page can use the same files. */
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';

export { sha256 };
export const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
export const equal = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
export const isZero = (a: Uint8Array): boolean => a.every((x) => x === 0);
export const u64 = (n: bigint): Uint8Array => {
  if (n < 0n || n >= 1n << 64n) throw new RangeError('not a u64');
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, true);
  return out;
};
export const u32 = (n: number): Uint8Array => { const out = new Uint8Array(4); new DataView(out.buffer).setUint32(0, n, true); return out; };
export const readU64 = (b: Uint8Array, at: number): bigint => new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(at, true);
export const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export const unhex = (s: string): Uint8Array => {
  if (!/^([0-9a-f]{2})*$/.test(s)) throw new RangeError('not hex');
  return Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
};
export function base64(b: Uint8Array): string { let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); }
/** Null for anything but the one canonical spelling. */
export function unbase64(s: string): Uint8Array | null {
  try { const b = Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); return base64(b) === s ? b : null; } catch { return null; }
}

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58(b: Uint8Array): string {
  let n = 0n, out = '';
  for (const x of b) n = n * 256n + BigInt(x);
  for (; n > 0n; n /= 58n) out = ALPHABET[Number(n % 58n)] + out;
  for (const x of b) { if (x !== 0) break; out = '1' + out; }
  return out;
}
/** Null for anything that isn't base58 of at most 1,232 bytes. */
export function decode58(s: string): Uint8Array | null {
  if (s.length > 1_700) return null;
  let n = 0n, zeros = 0;
  while (s[zeros] === '1') zeros++;
  for (const c of s) { const d = ALPHABET.indexOf(c); if (d < 0) return null; n = n * 58n + BigInt(d); }
  const digits = n === 0n ? '' : n.toString(16);
  return concat(new Uint8Array(zeros), unhex(digits.length % 2 ? `0${digits}` : digits));
}
/** Null unless `s` is the base58 form of exactly `length` bytes. */
export function unbase58(s: string, length: number): Uint8Array | null {
  const b = s.length > length * 1.4 + 1 ? null : decode58(s);
  return b?.length === length ? b : null;
}
export function key(s: string): Uint8Array { const b = unbase58(s, 32); if (!b) throw new RangeError(`not an address: ${s.slice(0, 50)}`); return b; }

export const onCurve = (b: Uint8Array): boolean => { try { ed25519.Point.fromBytes(b); return true; } catch { return false; } };
/** A program-derived address. */
export function derive(program: Uint8Array, ...seeds: Uint8Array[]): Uint8Array {
  for (let bump = 255; bump >= 0; bump--) {
    const at = sha256(concat(...seeds, Uint8Array.of(bump), program, utf8('ProgramDerivedAddress')));
    if (!onCurve(at)) return at;
  }
  throw new Error('no address');
}
