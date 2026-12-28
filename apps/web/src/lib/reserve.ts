import type { Rpc } from './exposure';

/**
 * Reads what the public buyback reserve did on Solana Mainnet, from finalized transactions only.
 *
 * SOL received   net SOL (or wrapped SOL) into the reserve, except from selling or moving tokens
 * Bought back    $PQPAY in, in a transaction where the reserve also paid at least 0.01 SOL beyond the network fee
 * Burned         SPL burn instructions for $PQPAY authorized by the reserve, which reduce the token's supply
 *
 * Everything else that moves SOL or tokens is listed too, so outflows are not hidden.
 * Transactions are read oldest first and added once each, so totals carry over between refreshes.
 */
export type EventKind = 'sol_received' | 'bought' | 'burned' | 'sol_sent' | 'tokens_received' | 'tokens_sent';
/** Amounts are integers in base units (lamports, or the token's smallest unit), as strings. */
export type ReserveEvent = { kind: EventKind; signature: string; time: number | null; lamports?: string; tokens?: string };
export type ReserveState = {
  version: 1; processed: number; slot: number; slotSignatures: string[];
  received: string; bought: string; burned: string; events: ReserveEvent[];
};
export const emptyState = (): ReserveState => ({ version: 1, processed: 0, slot: 0, slotSignatures: [], received: '0', bought: '0', burned: '0', events: [] });

const WSOL = 'So11111111111111111111111111111111111111112';
const MIN_SPEND = 10_000_000n;
/** Smaller receipts still count toward the total. They stay off the list so dust cannot flood it. */
const MIN_LISTED = 1_000_000n;
const PAGE = 1000, MAX_PAGES = 10, BATCH = 30, STEP = 5, KEEP = 25;

type Signature = { signature: string; slot: number; err: unknown; blockTime?: number | null };
type TokenBalance = { mint: string; owner?: string; uiTokenAmount: { amount: string } };
type Instruction = { parsed?: { type?: string; info?: Record<string, unknown> } | string };
export type ParsedTx = {
  meta: { fee: number; preBalances: number[]; postBalances: number[]; preTokenBalances?: TokenBalance[] | null; postTokenBalances?: TokenBalance[] | null; innerInstructions?: { instructions: Instruction[] }[] | null };
  transaction: { message: { accountKeys: { pubkey: string }[]; instructions: Instruction[] } };
};

export function classify(tx: ParsedTx, reserve: string, mint: string): Omit<ReserveEvent, 'signature' | 'time'>[] {
  const { meta, transaction: { message } } = tx;
  const index = message.accountKeys.findIndex((k) => k.pubkey === reserve);
  const held = (list: TokenBalance[] | null | undefined, m: string) =>
    (list ?? []).filter((b) => b.owner === reserve && b.mint === m).reduce((sum, b) => sum + BigInt(b.uiTokenAmount.amount), 0n);
  const change = (m: string) => held(meta.postTokenBalances, m) - held(meta.preTokenBalances, m);

  const sol = (index < 0 ? 0n : BigInt(meta.postBalances[index] ?? 0) - BigInt(meta.preBalances[index] ?? 0)) + change(WSOL);
  const spent = -sol - (index === 0 ? BigInt(meta.fee) : 0n);
  const burned = [...message.instructions, ...(meta.innerInstructions ?? []).flatMap((i) => i.instructions)]
    .reduce((sum, i) => sum + burnAmount(i, reserve, mint), 0n);
  const moved = change(mint) + burned;

  const events: Omit<ReserveEvent, 'signature' | 'time'>[] = [];
  if (moved > 0n && spent >= MIN_SPEND) events.push({ kind: 'bought', tokens: String(moved), lamports: String(spent) });
  else if (moved > 0n) events.push({ kind: 'tokens_received', tokens: String(moved) });
  else if (moved < 0n) events.push({ kind: 'tokens_sent', tokens: String(-moved), ...(sol > 0n && { lamports: String(sol) }) });
  if (sol > 0n && moved >= 0n) events.push({ kind: 'sol_received', lamports: String(sol) });
  else if (spent >= MIN_SPEND && moved <= 0n) events.push({ kind: 'sol_sent', lamports: String(spent) });
  if (burned > 0n) events.push({ kind: 'burned', tokens: String(burned) });
  return events;
}

function burnAmount(instruction: Instruction, reserve: string, mint: string): bigint {
  const parsed = instruction.parsed;
  if (!parsed || typeof parsed === 'string' || (parsed.type !== 'burn' && parsed.type !== 'burnChecked')) return 0n;
  const info = parsed.info as { mint?: string; authority?: string; multisigAuthority?: string; amount?: string; tokenAmount?: { amount?: string } } | undefined;
  if (info?.mint !== mint || (info.authority ?? info.multisigAuthority) !== reserve) return 0n;
  return BigInt(info.amount ?? info.tokenAmount?.amount ?? 0);
}

/** Adds what happened since `state`. `complete` is false while older transactions are still being read. */
export async function advance(state: ReserveState, reserve: string, mint: string, rpc: Rpc): Promise<{ state: ReserveState; complete: boolean }> {
  const done = new Set(state.slotSignatures);
  // Compared by slot, not by a cursor the server might not know yet: an unknown cursor would return, and recount, everything.
  const isNew = (s: Signature) => s.slot > state.slot || (s.slot === state.slot && !done.has(s.signature));
  const found: Signature[] = [];
  let before: string | undefined, reached = false;
  for (let page = 0; page < MAX_PAGES && !reached; page++) {
    const list = (await rpc('getSignaturesForAddress', [reserve, { limit: PAGE, commitment: 'finalized', ...(before && { before }) }])) as Signature[];
    found.push(...list.filter(isNew));
    reached = list.length < PAGE || list[list.length - 1]!.slot < state.slot;
    before = list[list.length - 1]?.signature;
  }
  if (!reached) throw new Error('Too many transactions to total safely');
  found.reverse();

  const next: ReserveState = { ...state, slotSignatures: [...state.slotSignatures], events: [...state.events] };
  const batch = found.slice(0, BATCH);
  let read = 0;
  reading: for (let i = 0; i < batch.length; i += STEP) {
    const part = batch.slice(i, i + STEP);
    const txs = await Promise.all(part.map(async (s) => s.err ? null : (rpc('getTransaction', [s.signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 1 }]) as Promise<ParsedTx | null>).catch(() => null)));
    for (const [j, s] of part.entries()) {
      const tx = txs[j];
      // Never skip one that could not be read: stop, and carry on from here next time.
      if (!s.err && !tx?.meta) break reading;
      if (tx) for (const event of classify(tx, reserve, mint)) add(next, { ...event, signature: s.signature, time: s.blockTime ?? null });
      if (s.slot !== next.slot) { next.slot = s.slot; next.slotSignatures = []; }
      next.slotSignatures.push(s.signature);
      next.processed++; read++;
    }
  }
  return { state: next, complete: read === found.length };
}

function add(state: ReserveState, event: ReserveEvent) {
  const plus = (total: string, value = '0') => String(BigInt(total) + BigInt(value));
  if (event.kind === 'sol_received') state.received = plus(state.received, event.lamports);
  if (event.kind === 'bought') state.bought = plus(state.bought, event.tokens);
  if (event.kind === 'burned') state.burned = plus(state.burned, event.tokens);
  if (event.kind === 'sol_received' && BigInt(event.lamports ?? 0) < MIN_LISTED) return;
  state.events = [event, ...state.events].slice(0, KEEP);
}
