import {
  base58Encode, base64ToBytes, bytesToHex, computeTransactionId, EdgenetRpc, findSystemTransfer, hexToBytes, MAX_TX_V2_BYTES,
  ML_DSA44_PUBLIC_KEY_LEN, ML_DSA44_SIGNATURE_LEN, parseTransactionV2, RpcError, SCHEME_ED25519, SCHEME_ML_DSA_44, verifyTypedSignature,
  type ParsedTransactionV2,
} from '@pq402xyz/sdk';

export const isTransactionId = (value: string) => /^[0-9a-f]{64}$/i.test(value.trim());

/** Accepts base64 or hex, with any whitespace. */
export function decodeWire(input: string): Uint8Array {
  const text = input.replace(/\s+/g, '').replace(/^"|"$/g, '');
  if (!text) throw new Error('Paste a transaction first.');
  const hex = text.replace(/^0x/i, '');
  if (/^[0-9a-f]+$/i.test(hex)) {
    if (hex.length % 2 === 0) return hexToBytes(hex.toLowerCase());
    // Long text that is all hex digits is not base64 by chance.
    if (hex.length > 40) throw new Error('That hex has an odd number of digits, so part of it is missing.');
  }
  if (!/^[A-Za-z0-9+/_-]+=*$/.test(text)) throw new Error('That is not base64 or hex.');
  try { return base64ToBytes(text.replace(/-/g, '+').replace(/_/g, '/')); } catch { throw new Error('That base64 is damaged or cut short.'); }
}

export type Segment = { label: string; offset: number; length: number; value: string; group: 'message' | 'signature' };
export type SignatureInfo = { scheme: 'ML-DSA-44' | 'Ed25519'; address: string; bytes: number; state: 'valid' | 'invalid' | 'unsigned' | 'unchecked' };
export type Inspection = {
  id: string; total: number; messageBytes: number; signatureBytes: number; limit: number; ed25519Signers: number;
  segments: Segment[]; signatures: SignatureInfo[]; transfer: { from: string; to: string; lamports: string } | null; parsed: ParsedTransactionV2;
};

const u32 = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(at, true);
const short = (b: Uint8Array) => { const hex = bytesToHex(b); return hex.length > 40 ? `${hex.slice(0, 24)}…${hex.slice(-12)}` : hex; };

/** Every byte of a TransactionV2, in wire order. The segment lengths always add up to the total. With `verify` off, a signature that is present is "unchecked". */
export function inspectTransaction(wire: Uint8Array, { verify = true } = {}): Inspection {
  const parsed = parseTransactionV2(wire);
  if (parsed.addresses.some((a) => a.length !== 32) || parsed.addresses.length < parsed.numRequiredSignatures) throw new Error('The address list is incomplete.');
  const segments: Segment[] = [];
  let offset = 0;
  const add = (label: string, length: number, value: string, group: Segment['group'] = 'message') => { segments.push({ label, offset, length, value, group }); offset += length; };

  add('Version byte', 1, `0x${parsed.version.toString(16)} (v2)`);
  add('Signer header', 3, `${parsed.numRequiredSignatures} signers, ${parsed.numReadonlySignedAccounts} read-only signed, ${parsed.numReadonlyUnsignedAccounts} read-only unsigned`);
  add('Config mask', 4, `0x${parsed.configMask.toString(16).padStart(2, '0')}`);
  add('Recent blockhash', 32, base58Encode(parsed.lifetimeSpecifier));
  add('Counts', 2, `${parsed.instructions.length} instruction${parsed.instructions.length === 1 ? '' : 's'}, ${parsed.addresses.length} addresses`);
  const system = '1'.repeat(32);
  parsed.addresses.forEach((a, i) => {
    const text = base58Encode(a);
    const role = i === 0 ? 'fee payer' : i < parsed.numRequiredSignatures ? 'signer' : text === system ? 'System Program' : 'account';
    add(`Address ${i} · ${role}`, 32, text);
  });
  if (parsed.configValues.length) {
    // Mask 0x0c is the one PQ402 writes: a compute-unit limit, then a loaded-accounts size limit.
    const value = parsed.configMask === 0x0c ? `${u32(parsed.configValues, 0).toLocaleString('en-US')} compute units, ${u32(parsed.configValues, 4).toLocaleString('en-US')} bytes of accounts` : short(parsed.configValues);
    add('Config values', parsed.configValues.length, value);
  }
  parsed.instructions.forEach((ix, i) => add(`Instruction ${i} header`, 4, `program ${ix.programIndex}, ${ix.accountIndexes.length} accounts, ${ix.data.length} data bytes`));
  const move = findSystemTransfer(parsed);
  const from = move && parsed.addresses[move.fromIndex], to = move && parsed.addresses[move.toIndex];
  const transfer = move && from && to ? { from: base58Encode(from), to: base58Encode(to), lamports: move.lamports.toString() } : null;
  parsed.instructions.forEach((ix, i) => {
    const isTransfer = transfer && parsed.instructions.length === 1;
    add(`Instruction ${i} payload`, ix.accountIndexes.length + ix.data.length, isTransfer ? `transfer ${BigInt(transfer.lamports).toLocaleString('en-US')} lamports` : short(ix.data));
  });
  const messageBytes = offset;

  const signatures = parsed.signatures.map((sig, i): SignatureInfo => {
    const address = base58Encode(parsed.addresses[i]!);
    if (sig.scheme === SCHEME_ML_DSA_44 && sig.publicKey) {
      add(`Signature ${i} · scheme`, 1, '0x01 (ML-DSA-44)', 'signature');
      add(`Signature ${i} · bump`, 1, String(sig.bump), 'signature');
      add(`Signature ${i} · public key`, ML_DSA44_PUBLIC_KEY_LEN, short(sig.publicKey), 'signature');
      add(`Signature ${i} · signature`, ML_DSA44_SIGNATURE_LEN, short(sig.signature), 'signature');
      const state = sig.signature.every((b) => b === 0) ? 'unsigned' : !verify ? 'unchecked' : verifyTypedSignature(parsed, i) ? 'valid' : 'invalid';
      return { scheme: 'ML-DSA-44', address, bytes: 2 + ML_DSA44_PUBLIC_KEY_LEN + ML_DSA44_SIGNATURE_LEN, state };
    }
    add(`Signature ${i} · scheme`, 1, '0x00 (Ed25519)', 'signature');
    add(`Signature ${i} · signature`, sig.signature.length, short(sig.signature), 'signature');
    return { scheme: 'Ed25519', address, bytes: 1 + sig.signature.length, state: 'unchecked' };
  });

  return {
    id: computeTransactionId(wire), total: wire.length, messageBytes, signatureBytes: offset - messageBytes, limit: MAX_TX_V2_BYTES,
    ed25519Signers: parsed.signatures.filter((s) => s.scheme === SCHEME_ED25519).length, segments, signatures, transfer, parsed,
  };
}

export type ChainTransaction = { slot: number; blockTime: number | null; failed: boolean; wire: Uint8Array };
type RawTransaction = { slot: number; blockTime: number | null; meta: { err: unknown } | null; transaction: [string, string] };

/** Edgenet's server didn't answer at all. `lookUp` says why: it can be the visitor's connection, an outage, or the end of the network. */
export class NoAnswer extends Error {}

/** An HTTP error from the server's address counts as no answer, except 429. JSON-RPC errors have negative codes, and they are answers. */
const answered = (error: unknown): error is RpcError => error instanceof RpcError && (error.code! < 400 || error.code === 429);

async function ask<T>(rpc: EdgenetRpc, method: string, params: unknown[]): Promise<T> {
  let result: T | undefined;
  try { result = await rpc.call<T | undefined>(method, params); } catch (error) {
    throw answered(error) ? new Error(`The test network could not look that up: ${error.message}`) : new NoAnswer('The test network didn’t answer.', { cause: error });
  }
  // JSON without a result comes from whatever is at the address now. It doesn't say that a transaction is unknown.
  if (result === undefined) throw new NoAnswer('The test network didn’t answer.');
  return result;
}

/** The confirmed transaction from Edgenet, or null when the network does not know the ID. */
export async function fetchTransaction(id: string, rpc = new EdgenetRpc()): Promise<ChainTransaction | null> {
  const raw = await ask<RawTransaction | null>(rpc, 'getTransaction', [id.trim().toLowerCase(), { encoding: 'base64', commitment: 'confirmed', maxSupportedTransactionVersion: 2 }]);
  if (!raw) return null;
  return { slot: raw.slot, blockTime: raw.blockTime, failed: Boolean(raw.meta?.err), wire: base64ToBytes(raw.transaction[0]) };
}

/** The most recent two-signature v2 payment involving `address`. */
export async function findLatestPayment(address: string, rpc = new EdgenetRpc()): Promise<Uint8Array | null> {
  const list = await ask<{ signature: string; err: unknown }[]>(rpc, 'getSignaturesForAddress', [address, { limit: 20, commitment: 'confirmed' }]);
  for (const item of list) {
    if (item.err || !isTransactionId(item.signature)) continue;
    const found = await fetchTransaction(item.signature, rpc);
    if (found?.wire[0] === 0x82 && found.wire[1] === 2) return found.wire;
  }
  return null;
}
