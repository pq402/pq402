import {
  base58Decode, bytesToHex, equalBytes, MAX_TX_V2_BYTES, ML_DSA44_TYPED_SIGNATURE_LEN, SCHEME_ED25519, SCHEME_ML_DSA_44,
  transactionIdHex, TX_VERSION_V2, typedSignerAddressAtBump, verifyMlDsa44,
} from '@pq402xyz/sdk';
import { decodeWire, inspectTransaction, isTransactionId, type Inspection } from './inspect';

/** A full frame is 16,384 hex digits. This leaves room for spaces and line breaks. */
const MAX_INPUT_CHARS = 60_000;
const n = (value: number) => value.toLocaleString('en-US');

export type InspectorInput = { kind: 'id'; id: string } | { kind: 'mainnet'; signature: string } | { kind: 'wire'; wire: Uint8Array };

/** Tells an Edgenet ID, a Mainnet signature and raw bytes apart. */
export function readInput(text: string): InspectorInput {
  if (text.length > MAX_INPUT_CHARS) throw new Error(`That is too long to be a TransactionV2, which is at most ${n(MAX_TX_V2_BYTES)} bytes.`);
  const value = text.trim();
  if (isTransactionId(value)) return { kind: 'id', id: value.toLowerCase() };
  if (/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value)) {
    const bytes = base58Decode(value);
    // Edgenet's block index lists an ID as base58(id || 32 bytes of 0xff).
    if (bytes.length === 64) return bytes.subarray(32).every((b) => b === 0xff) ? { kind: 'id', id: bytesToHex(bytes.subarray(0, 32)) } : { kind: 'mainnet', signature: value };
  }
  return { kind: 'wire', wire: decodeWire(value) };
}

export type RegionKind = 'header' | 'message' | 'signer' | 'headroom';
export type Part = { key: string; name: string; offset: number; length: number; value: string; meaning: string };
export type Region = Omit<Part, 'value'> & { kind: RegionKind; parts: Part[] };
/** `regions` covers the whole frame in order: every byte of the transaction, then the headroom under the limit. */
export type Dissection = { wire: Uint8Array; inspection: Inspection; regions: Region[] };

/** Where the lengths written in the transaction say it ends. Fails with what is missing when that is past the last byte. */
function declaredEnd(wire: Uint8Array): number {
  const need = (end: number, what: string) => {
    if (end > wire.length) throw new Error(`The transaction is cut short. It has ${n(wire.length)} bytes, and ${what} would end at byte ${n(end)}.`);
  };
  need(42, 'the header');
  const signers = wire[1]!, instructions = wire[40]!, addresses = wire[41]!;
  let bits = 0;
  for (const byte of wire.subarray(4, 8)) for (let rest = byte; rest; rest >>= 1) bits += rest & 1;
  let end = 42 + addresses * 32 + bits * 4;
  need(end + instructions * 4, 'the address list and instruction headers');
  const headers = wire.subarray(end, end += instructions * 4);
  for (let i = 0; i < headers.length; i += 4) end += headers[i + 1]! + headers[i + 2]! + headers[i + 3]! * 256;
  need(end, 'the message');
  for (let i = 1; i <= signers; i += 1) {
    need(end + 1, `the scheme byte of signature ${i} of ${signers}`);
    const scheme = wire[end]!;
    if (scheme !== SCHEME_ML_DSA_44 && scheme !== SCHEME_ED25519) throw new Error(`Signature ${i} has scheme byte 0x${bytesToHex(wire.subarray(end, end + 1))}. Only 0x01 (ML-DSA-44) and 0x00 (Ed25519) are defined.`);
    end += scheme === SCHEME_ML_DSA_44 ? ML_DSA44_TYPED_SIGNATURE_LEN : 65;
    need(end, `signature ${i} of ${signers}`);
  }
  return end;
}

/** Splits a transaction into regions. Nothing is verified here. */
export function dissect(wire: Uint8Array): Dissection {
  if (!wire.length) throw new Error('Paste a transaction first.');
  if (wire.length > MAX_TX_V2_BYTES) throw new Error(`That is ${n(wire.length)} bytes. A TransactionV2 on the test network is at most ${n(MAX_TX_V2_BYTES)}.`);
  if (wire[0] !== TX_VERSION_V2) throw new Error(`That is not a TransactionV2. It starts with 0x${bytesToHex(wire.subarray(0, 1))}, and version 2 starts with 0x82.`);
  const extra = wire.length - declaredEnd(wire);
  if (extra) throw new Error(`There ${extra === 1 ? 'is 1 extra byte' : `are ${n(extra)} extra bytes`} after the last signature. A TransactionV2 ends where its last signature ends.`);
  let inspection: Inspection;
  try { inspection = inspectTransaction(wire, { verify: false }); }
  catch (error) { throw new Error(`That breaks a TransactionV2 rule: ${error instanceof Error ? error.message : 'it could not be read'}.`, { cause: error }); }

  const parts = inspection.segments.map((s): Part => ({ key: String(s.offset), name: signerLabel(s.label), offset: s.offset, length: s.length, value: s.value, meaning: meaningOf(s.label) }));
  const within = (from: number, to: number) => parts.filter((p) => p.offset >= from && p.offset < to);
  const headerEnd = parts.find((p) => p.name.startsWith('Address '))?.offset ?? inspection.messageBytes;
  const regions: Region[] = [
    { key: 'header', kind: 'header', name: 'Version and header', offset: 0, length: headerEnd, meaning: 'What kind of transaction this is, how many signatures it needs, its recent blockhash, and how many addresses and instructions follow. It is part of the signed message.', parts: within(0, headerEnd) },
    { key: 'message', kind: 'message', name: 'Message body', offset: headerEnd, length: inspection.messageBytes - headerEnd, meaning: 'The accounts, limits and instructions. Together with the header, this is what every signer signs.', parts: within(headerEnd, inspection.messageBytes) },
  ];
  let offset = inspection.messageBytes;
  inspection.signatures.forEach((s, i) => {
    const signer = within(offset, offset + s.bytes);
    regions.push({
      key: `signer-${i}`, kind: 'signer', name: `Signer ${i + 1} · ${s.scheme}`, offset, length: s.bytes, parts: signer,
      meaning: `${i === 0 ? 'The fee payer’s' : 'This signer’s'} ${s.scheme === 'ML-DSA-44' ? 'scheme byte, bump, public key and signature' : 'scheme byte and signature. An Ed25519 address is its own public key'}.${s.state === 'unsigned' ? ' The signature is all zeros: a placeholder, not signed yet.' : ''}`,
    });
    offset += s.bytes;
  });
  if (offset < inspection.limit) regions.push({ key: 'headroom', kind: 'headroom', name: 'Headroom', offset, length: inspection.limit - offset, meaning: `Not part of the transaction. It is what is left under the test network’s ${n(inspection.limit)}-byte limit.`, parts: [] });
  return { wire, inspection, regions };
}

/** The field list counts signatures from 0, as the wire format does. People see "Signer 1" and "Signer 2". */
export const signerLabel = (label: string) => label.replace(/^Signature (\d+) ·/, (_, i: string) => `Signer ${Number(i) + 1} ·`);

const MEANINGS: [RegExp, string][] = [
  [/^Version/, 'Marks the bytes as a versioned transaction, version 2.'],
  [/^Signer header/, 'How many signatures are required, and how many accounts are read-only.'],
  [/^Config mask/, 'One bit for each limit or fee set later in the message.'],
  [/^Recent blockhash/, 'Ties the transaction to a recent block, so it expires.'],
  [/^Counts/, 'How many instructions and addresses follow.'],
  [/^Address/, 'An account the transaction uses. Signers come first, and the first one pays the fee. An ML-DSA-44 signer’s address is a hash that commits to its public key.'],
  [/^Config values/, 'The limits and fees that the config mask turned on, 4 bytes for each bit.'],
  [/header$/, 'Which program to call, with how many accounts and how much data.'],
  [/payload$/, 'The instruction’s account indexes, then its data.'],
  [/scheme$/, 'Which signature algorithm this signer uses.'],
  [/bump$/, 'The number that, hashed with the public key, gives an address no Ed25519 key can have.'],
  [/public key$/, 'The ML-DSA-44 public key. It has to be here, because a 32-byte address only holds a hash of it.'],
  [/signature$/, 'The signature over the whole message.'],
];
const meaningOf = (label: string) => MEANINGS.find(([pattern]) => pattern.test(label))?.[1] ?? '';

export type Rect = { x: number; y: number; width: number; height: number };
/** The cells a byte range covers when bytes fill rows of `columns`: at most a part row, a block and a part row. */
export function byteRects(offset: number, length: number, columns: number): Rect[] {
  const rects: Rect[] = [];
  const end = offset + length;
  for (let at = offset; at < end;) {
    const x = at % columns;
    const height = x === 0 && end - at >= columns ? Math.floor((end - at) / columns) : 1;
    const width = Math.min(columns - x, end - at);
    rects.push({ x, y: Math.floor(at / columns), width, height });
    at += width * height;
  }
  return rects;
}

/** The region at a byte, and the field inside it if there is one. */
export function locate({ regions }: Dissection, byte: number): { region: Region; part?: Part } | null {
  const holds = (r: { offset: number; length: number }) => byte >= r.offset && byte < r.offset + r.length;
  const region = regions.find(holds);
  return region ? { region, part: region.parts.find(holds) } : null;
}

/** Lines of `perLine` bytes, each led by its decimal offset in the transaction. */
export function hexLines(wire: Uint8Array, offset: number, length: number, perLine: number): string {
  const lines: string[] = [];
  const end = Math.min(offset + length, wire.length);
  for (let at = offset; at < end; at += perLine) lines.push(`${String(at).padStart(4, '0')}  ${bytesToHex(wire.subarray(at, Math.min(at + perLine, end))).replace(/..(?=.)/g, '$& ')}`);
  return lines.join('\n');
}

export type CheckState = 'pass' | 'fail' | 'unsigned' | 'skipped' | 'computed';
export type CheckResult = { state: CheckState; detail: string };
export type PlannedCheck = { key: string; label: string; run: () => CheckResult };
export type CheckDone = CheckResult & { key: string; label: string; ms: number };

/** The checks for this transaction, not yet run. `requestedId` is the ID someone asked for, when the bytes came from a lookup. */
export function planChecks({ inspection: { parsed } }: Dissection, requestedId?: string): PlannedCheck[] {
  const checks = parsed.signatures.flatMap((typed, i): PlannedCheck[] => {
    const name = `Signer ${i + 1}`, address = parsed.addresses[i]!;
    if (typed.scheme !== SCHEME_ML_DSA_44 || !typed.publicKey || typed.bump === undefined) {
      return [{ key: `signature-${i}`, label: `${name} signature`, run: () => ({ state: 'skipped', detail: 'This is an Ed25519 signature. This tool only verifies ML-DSA-44.' }) }];
    }
    const { publicKey, bump, signature } = typed;
    return [
      { key: `address-${i}`, label: `${name} address`, run: () => {
        let derived: Uint8Array | null = null;
        // Throws when the result is a point on the Ed25519 curve, which a typed address must not be.
        try { derived = typedSignerAddressAtBump(publicKey, bump); } catch { /* Reported below. */ }
        return derived && equalBytes(derived, address) ? { state: 'pass', detail: `The public key and bump ${bump} give this signer’s address.` } : { state: 'fail', detail: `The public key and bump ${bump} don’t give this signer’s address.` };
      } },
      { key: `signature-${i}`, label: `${name} signature`, run: () => {
        if (signature.every((b) => b === 0)) return { state: 'unsigned', detail: 'All zeros. This signer hasn’t signed yet.' };
        return verifyMlDsa44(signature, parsed.message, publicKey, { context: address }) ? { state: 'pass', detail: 'ML-DSA-44 accepts it for this message, key and address.' } : { state: 'fail', detail: 'ML-DSA-44 rejects it for this message, key and address.' };
      } },
    ];
  });
  return [...checks, { key: 'id', label: 'Transaction ID', run: () => {
    const id = transactionIdHex(parsed.message);
    if (!requestedId) return { state: 'computed', detail: `BLAKE3 of the message gives ${id}. No ID was asked for, so there is nothing to compare it with.` };
    return id === requestedId.trim().toLowerCase() ? { state: 'pass', detail: 'BLAKE3 of the message gives the ID that was asked for.' } : { state: 'fail', detail: `BLAKE3 of the message gives ${id}, which is not the ID that was asked for.` };
  } }];
}

/** Runs one check and measures it. A check that throws has failed. */
export function runCheck({ key, label, run }: PlannedCheck): CheckDone {
  const started = performance.now();
  let result: CheckResult;
  try { result = run(); } catch { result = { state: 'fail', detail: 'The check could not be completed.' }; }
  return { key, label, ...result, ms: performance.now() - started };
}

/** True only when every signer is ML-DSA-44, every address and signature passed, and the ID didn't disagree. */
export const allPassed = (done: CheckDone[]) => done.length > 1 && done.every(({ key, state }) => state === 'pass' || (key === 'id' && state === 'computed'));
