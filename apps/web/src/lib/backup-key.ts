import { createHash } from 'node:crypto';
import { base58Decode, base58Encode, isOnCurve } from '@pq402xyz/sdk';
import type { Rpc } from './exposure';

/**
 * Has a wallet recorded post-quantum backup keys in Solana's key registry? Read-only.
 *
 * The layout is that of https://github.com/solana-program/pq-key-registry (docs/PROTOCOL.md, account version 1),
 * read at commit c9fedb99. Its program ID was still a placeholder then, so nothing is looked up until
 * PQ402_KEY_REGISTRY_PROGRAM_ID names the program that Solana has published for Mainnet.
 */
export type BackupKey =
  /** The registry has a root for this wallet. It doesn't show whose keys they are, or that the holder still has them. */
  | 'registered'
  | 'none'
  /** Mainnet didn't answer, or the account isn't one that this version understands. */
  | 'unread'
  /** There is no registry on Mainnet to ask yet. */
  | 'not_open';

const SEED = Buffer.from('registry'), MARKER = Buffer.from('ProgramDerivedAddress');
const VERSION = 1, BYTES = 74;

/** Null while it isn't set. A value that isn't an address, or is the placeholder, counts as not set. */
export function registryProgram(value = process.env.PQ402_KEY_REGISTRY_PROGRAM_ID): string | null {
  try {
    const bytes = base58Decode(value?.trim() ?? '');
    return bytes.length === 32 && bytes.some(Boolean) ? base58Encode(bytes) : null;
  } catch { return null; }
}

/** The registry account of a wallet: the program address of `["registry", wallet]`, and its bump. */
export function registryAddress(wallet: string, program: string): { address: string; bump: number } {
  const key = base58Decode(wallet), id = base58Decode(program);
  for (let bump = 255; bump >= 0; bump--) {
    const hash = createHash('sha256').update(SEED).update(key).update(Uint8Array.of(bump)).update(id).update(MARKER).digest();
    if (!isOnCurve(hash)) return { address: base58Encode(hash), bump };
  }
  throw new Error('No program address');
}

/** Never throws. Anything but a well-formed account of this very wallet is `unread`, so a new layout can't pass for a registration. */
export async function readBackupKey(wallet: string, rpc: Rpc, program = registryProgram()): Promise<BackupKey> {
  if (!program) return 'not_open';
  try {
    const { address, bump } = registryAddress(wallet, program);
    const answer = (await rpc('getAccountInfo', [address, { encoding: 'base64', commitment: 'confirmed' }])) as { value: { owner: string; data: unknown } | null };
    const account = answer.value;
    if (account === null) return 'none';
    // Anyone can send SOL to the address before the wallet registers. That makes an ordinary, empty account.
    if (account.owner === '11111111111111111111111111111111') return 'none';
    if (account.owner !== program || !Array.isArray(account.data)) return 'unread';
    const data = Buffer.from(String(account.data[0]), 'base64');
    const valid = data.length === BYTES && data[0] === VERSION && data[1] === bump && data.subarray(2, 34).equals(base58Decode(wallet)) && data.subarray(34, 66).some(Boolean);
    return valid ? 'registered' : 'unread';
  } catch { return 'unread'; }
}
