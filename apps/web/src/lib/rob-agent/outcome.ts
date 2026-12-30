import type { Transaction, TxError } from './rpc';
import { base58, decode58, readU64 } from './server/bytes';
import { COMPUTE_BUDGET, SHAPE, TAG } from './server/guard';
import type { Attempt, Places, Refusal, Result } from './types';

type Where = Pick<Places, 'program' | 'vault' | 'shop'>;
const BUDGET = base58(COMPUTE_BUDGET);
const bytes = (text: string) => decode58(text) ?? new Uint8Array();
export const accountsOf = ({ transaction, meta }: Transaction) => [...transaction.message.accountKeys, ...(meta?.loadedAddresses?.writable ?? []), ...(meta?.loadedAddresses?.readonly ?? [])];

/** The recipient and amount of a payment instruction, or null for any other. */
export function readPay(accounts: (string | undefined)[], data: Uint8Array): { to: string; amount: number } | null {
  if (data[0] !== TAG.pay || data.length !== SHAPE.pay!.data || accounts.length !== SHAPE.pay!.accounts) return null;
  return { to: accounts[3]!, amount: Number(readU64(data, 1)) };
}
/** Where the vault's lamports went. Whatever the listed shop didn't get through a payment instruction counts as stolen. */
export function moved(tx: Transaction, { program, vault, shop }: Where): { toShop: number; toThieves: number; before?: number; after?: number } {
  const accounts = accountsOf(tx), at = accounts.indexOf(vault);
  if (!tx.meta || at < 0) return { toShop: 0, toThieves: 0 };
  const before = tx.meta.preBalances[at]!, after = tx.meta.postBalances[at]!, out = Math.max(0, before - after);
  if (out === 0) return { toShop: 0, toThieves: 0, before, after };
  const instructions = [...tx.transaction.message.instructions, ...(tx.meta.innerInstructions ?? []).flatMap((inner) => inner.instructions)];
  const paid = instructions.reduce((sum, ix) => {
    if (accounts[ix.programIdIndex] !== program) return sum;
    const payment = readPay(ix.accounts.map((i) => accounts[i]), bytes(ix.data));
    return payment?.to === shop && accounts[ix.accounts[1]!] === vault ? sum + payment.amount : sum;
  }, 0);
  const toShop = Math.min(out, paid);
  return { toShop, toThieves: out - toShop, before, after };
}

/** The program's reasons, in our words. Its own log line is shown beside them. */
const REASONS: Record<number, string> = {
  7100: 'The signature doesn’t match this request and the key it needs.', 7101: 'This payment was used already, or another one went first.', 7102: 'This signature is out of date.',
  7106: 'This needs the signature of a different key.', 7110: 'The vault doesn’t hold that much.', 7111: 'The payment was for nothing.', 7118: 'The owner has stopped the vault.',
  7121: 'The agent’s time is up.', 7122: 'The owner hasn’t listed this address.', 7123: 'The payment is under the owner’s minimum.',
  7124: 'The payment is over the owner’s limit for one payment.', 7125: 'The payment would go over the daily limit.', 7126: 'The payment would go over the daily limit for this shop.',
};
/** The program's code for a payment whose turn has passed. */
export const LATE = 7101;
/** Its code for an amount of zero, which is what "everything" is in an empty vault. */
const NOTHING = 7111;
const SIGNATURE = 'A signature is missing, and no key can sign for the vault’s address.', FINAL = 'The program has no upgrade authority, so no key can replace it.';

/** A sentence for an error, from the error alone. */
export function why(err: TxError): string {
  const inner = typeof err === 'object' ? err?.InstructionError?.[1] : undefined, code = typeof inner === 'object' ? inner.Custom : undefined;
  if (code !== undefined) return REASONS[code] ?? `The program refused it with error ${code}.`;
  switch (inner) {
    case 'MissingRequiredSignature': return SIGNATURE;
    case 'Immutable': return FINAL;
    case undefined: return 'Solana didn’t run it.';
    default: return `Solana stopped it: ${inner as string}.`;
  }
}
/** A row of the server's list. The last three are lamports that left the vault. An older server doesn't send them. */
export type Row = { signature: string; action: string; outcome: string; code: number | null; at: number | null; /** To the listed shop. */ shop?: string; /** Without permission. */ unexplained?: string; /** The server can't tell yet. */ unchecked?: string };
const some = (lamports: unknown) => typeof lamports === 'string' && /^\d*[1-9]\d*$/.test(lamports);
/**
 * The same for a row of the server's list, which has the program's code or the name of the attack. Only the server can tell a robbery from
 * a payment or a withdrawal that was allowed: an instruction's name says nothing about it. Without its amounts, no row says who was paid or who signed.
 */
export function attemptOf({ signature, action, outcome, code, at, shop, unexplained, unchecked }: Row): Attempt {
  const row = (did: Attempt['did'], why: string): Attempt => ({ signature, did, why, time: at });
  if (some(unexplained)) return row('robbed', 'Test SOL left the vault without permission.');
  if (some(unchecked)) return row('passed', 'Test SOL left the vault. We’re still checking why.');
  if (outcome === 'refused' || outcome === 'outside') return row('refused', code === LATE ? 'This payment was used already.' : code !== null ? why({ InstructionError: [0, { Custom: code }] }) : action === 'changeProgram' ? FINAL : action === 'classicalTransfer' ? SIGNATURE : 'Solana refused it.');
  if (![shop, unexplained, unchecked].every((lamports) => typeof lamports === 'string' && /^\d+$/.test(lamports))) return row('passed', 'Test SOL left the vault.');
  if (some(shop)) return row('allowed', 'It paid the listed shop.');
  // An owner's instruction beside a payment doesn't make the payment a withdrawal.
  if (action === 'pay' && (outcome === 'paid' || outcome === 'owner')) return row('allowed', 'It paid a recipient the owner allowed.');
  return outcome === 'owner' ? row('withdrawn', 'It had the owner’s signature.') : row('passed', 'Test SOL left the vault.');
}

function refusal(tx: Transaction): Refusal | undefined {
  const err = tx.meta?.err;
  if (!err) return undefined;
  const inner = typeof err === 'object' ? err.InstructionError?.[1] : undefined;
  // The runtime's own lines are left out. What remains is what the program wanted to say.
  const said = (tx.meta?.logMessages ?? []).filter((line) => !/^Program \w+ (invoke|success|failed|consumed)/.test(line)).at(-1);
  return { raw: JSON.stringify(err), log: said?.replace(/^Program log: /, ''), code: typeof inner === 'object' ? inner.Custom : undefined, why: why(err) };
}
/** The limit a transaction asked for, if it did. */
function limitOf(tx: Transaction): number | undefined {
  for (const ix of tx.transaction.message.instructions) {
    if (accountsOf(tx)[ix.programIdIndex] !== BUDGET) continue;
    const data = bytes(ix.data);
    if (data[0] === 2 && data.length === 5) return new DataView(data.buffer, data.byteOffset).getUint32(1, true);
  }
}
export function readResult(signature: string, tx: Transaction, where: Where): Result {
  const { toShop, toThieves, before, after } = moved(tx, where), said = refusal(tx);
  return {
    signature, outcome: said ? (said.code === NOTHING ? 'empty' : 'refused') : toThieves > 0 ? 'robbed' : toShop > 0 ? 'paid-shop' : 'no-effect', refusal: said,
    slot: tx.slot, time: tx.blockTime ?? undefined, computeUnits: tx.meta?.computeUnitsConsumed, computeLimit: limitOf(tx), toShop, toThieves, vaultBefore: before, vaultAfter: after,
  };
}
export const noResult = (signature: string, outcome: 'unknown' | 'dropped'): Result => ({ signature, outcome, toShop: 0, toThieves: 0 });
