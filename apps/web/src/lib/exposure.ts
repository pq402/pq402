import { base58Decode, base58Encode, isOnCurve } from '@pq402xyz/sdk';
import { readBackupKey, type BackupKey } from './backup-key';

/**
 * Quantum exposure of one Mainnet address. Read-only.
 *
 * On Solana an ordinary address IS its Ed25519 public key, so signing history does not decide exposure:
 * the key is public once the address appears on-chain, even if the wallet has only ever received.
 * (Bitcoin and Ethereum addresses are often hashes of the key. That reasoning does not carry over.)
 */
export type Verdict = 'exposed' | 'unused' | 'no_key' | 'not_wallet' | 'unconfirmed';
export type Chain = {
  lamports: number;
  kind: 'wallet' | 'program' | 'token account' | 'token mint' | 'stake account' | 'program account' | 'none';
  /** null when the history was not requested or could not be read. */
  history: null | {
    /** Capped at 1,000, the most one request returns. */
    transactions: number;
    capped: boolean;
    /** true: found a transaction signed by this address. false: read them all, none. null: only a sample was read. */
    signed: boolean | null;
    read: number;
    /** Times of the oldest and newest transaction counted, or null if unknown. When capped, the wallet is older than `oldestAt`. */
    oldestAt: string | null;
    newestAt: string | null;
  };
};
export type Exposure = {
  address: string;
  verdict: Verdict;
  chain: Chain | null;
  /** Null for an address that no wallet key controls directly. Left out by callers that don't look it up. It never changes the verdict or the grade. */
  backupKey?: BackupKey | null;
  checkedAt: string;
};
export type Rpc = (method: string, params: unknown[]) => Promise<unknown>;

const SYSTEM = '11111111111111111111111111111111';
const STAKE = 'Stake11111111111111111111111111111111111111';
const TOKEN = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
const LIMIT = 1000, SAMPLE = 5;

export type Account = { lamports: number; owner: string; executable: boolean; space?: unknown; data?: unknown };
/** In both token programs a plain mint has 82 bytes. A Token-2022 mint with extensions says so in byte 165. A multisig, 355 bytes, has no such byte. */
const TYPE_AT = 165, MINT_BYTES = 82, MULTISIG_BYTES = 355;
/** How accounts are read: one byte of data for each. A program or a large account could otherwise make the answer many megabytes. */
export const READ_ACCOUNT = { encoding: 'base64', dataSlice: { offset: TYPE_AT, length: 1 }, commitment: 'confirmed' } as const;
/** One entry of getSignaturesForAddress, newest first. */
type Seen = { signature: string; blockTime?: number | null };
const timeOf = (seen: Seen | undefined) => (seen?.blockTime ? new Date(seen.blockTime * 1000).toISOString() : null);
type Tx = { transaction?: { message?: { accountKeys?: unknown[]; header?: { numRequiredSignatures?: number } } } } | null;

export function parseAddress(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 100) return null;
  try { const bytes = base58Decode(value.trim()); return bytes.length === 32 ? base58Encode(bytes) : null; } catch { return null; }
}

/** With `history` off this is one fast lookup, so the page can show a result while the slower history loads. */
export async function checkExposure(address: string, rpc: Rpc, history = true): Promise<Exposure> {
  const onCurve = isOnCurve(base58Decode(address));
  const [account, list, backupKey] = await Promise.all([
    (rpc('getAccountInfo', [address, READ_ACCOUNT]) as Promise<{ value: Account | null }>).catch(() => null),
    history ? (rpc('getSignaturesForAddress', [address, { limit: LIMIT, commitment: 'confirmed' }]) as Promise<Seen[]>).catch(() => null) : null,
    onCurve ? readBackupKey(address, rpc) : null,
  ]);
  const kind = account && kindOf(account.value);
  const chain: Chain | null = account && kind ? {
    lamports: account.value?.lamports ?? 0, kind,
    history: list && { transactions: list.length, capped: list.length >= LIMIT, ...(await findSigned(address, list, rpc)), oldestAt: timeOf(list.at(-1)), newestAt: timeOf(list[0]) },
  } : null;
  const verdict = verdictOf(onCurve, kind, list && list.length > 0);
  return { address, verdict, chain, backupKey: verdict === 'not_wallet' ? null : backupKey, checkedAt: new Date().toISOString() };
}

/** `kind` and `used` (does Mainnet have a transaction that names the address?) are null when they couldn't be read. */
export function verdictOf(onCurve: boolean, kind: Chain['kind'] | null, used: boolean | null): Verdict {
  if (!onCurve) return 'no_key';
  if (kind && kind !== 'wallet' && kind !== 'none') return 'not_wallet';
  if (kind === 'wallet' || used) return 'exposed';
  return kind === 'none' && used === false ? 'unused' : 'unconfirmed';
}

/** Reads every transaction of a quiet address, or a few spread from newest to oldest for a busy one. */
async function findSigned(address: string, list: { signature: string }[], rpc: Rpc): Promise<{ signed: boolean | null; read: number }> {
  const last = list.length - 1;
  const picks = list.length <= SAMPLE ? list : [0, 1, 2, Math.floor(last / 2), last].map((i) => list[i]!);
  const txs = await Promise.all(picks.map((t) => (rpc('getTransaction', [t.signature, { encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: 1 }]) as Promise<Tx>).catch(() => null)));
  const read = txs.filter(Boolean).length;
  return { signed: txs.some((t) => signedBy(t, address)) ? true : read === list.length ? false : null, read };
}

/** Required signers come first in accountKeys. */
export function signedBy(tx: Tx, address: string): boolean {
  const message = tx?.transaction?.message;
  return (message?.accountKeys ?? []).slice(0, message?.header?.numRequiredSignatures ?? 0).includes(address);
}

function isMint({ space, data }: Account): boolean {
  if (space === MINT_BYTES) return true;
  const byte = Array.isArray(data) && typeof data[0] === 'string' ? Buffer.from(data[0], 'base64')[0] : undefined;
  return space !== MULTISIG_BYTES && byte === 1;
}

/** Of an account that was read with `READ_ACCOUNT`. */
export function kindOf(account: Account | null): Chain['kind'] {
  if (!account) return 'none';
  if (account.executable) return 'program';
  if (account.owner === SYSTEM) return 'wallet';
  if (account.owner === STAKE) return 'stake account';
  if (TOKEN.includes(account.owner)) return isMint(account) ? 'token mint' : 'token account';
  return 'program account';
}

const PUBLIC_RPC = 'https://api.mainnet-beta.solana.com';

/**
 * Only the read methods above are ever sent. PQ402_MAINNET_RPC_URL can point at a dedicated provider;
 * if that is busy or down, the public server is tried once. Errors never include the URL, which can hold a key.
 */
export const mainnetRpc: Rpc = async (method, params) => {
  const dedicated = process.env.PQ402_MAINNET_RPC_URL?.trim();
  if (dedicated) {
    try { return await send(dedicated, method, params, 5000); } catch { /* Fall through to the public server. */ }
  }
  return send(PUBLIC_RPC, method, params, 9000);
};

async function send(url: string, method: string, params: unknown[], timeoutMs: number): Promise<unknown> {
  const response = await fetch(url, {
    method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(timeoutMs),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!response.ok) throw new Error(`Mainnet RPC ${response.status}`);
  const body = (await response.json()) as { result?: unknown; error?: unknown };
  if (body.error || body.result === undefined) throw new Error('Mainnet RPC error');
  return body.result;
}
