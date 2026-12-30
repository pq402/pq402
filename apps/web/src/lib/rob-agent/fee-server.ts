import { fetchInTime } from '../in-time';
import { forServer, type Now, type Target } from './attacks';
import { inTurn } from './in-turn';
import { attemptOf, LATE, noResult, readResult, type Row } from './outcome';
import { codeOf, noAnswer, RobProblem } from './problem';
import type { Transaction } from './rpc';
import { base64, hex, unbase64, unhex } from './server/bytes';
import type { Budget } from './server/tx';
import type { AttackId, AttackResult, Attempt, Closed, Payment, Reply, Result, Totals, Vault, WalletResult } from './types';

/** The page's side of the server that pays the fees, counts the attempts and runs the talking agent. The page itself has no secret key of ours. */
export type ServerState = {
  attacks: Closed; chat: Closed; demo: Closed;
  vault: Vault | null;
  /** True when the program has no upgrade authority. Null when nobody could look. */
  final: boolean | null;
  feePayer: string; now: Now | null;
};
type RawState = {
  networkState: string; attacks: string; chat: string; attacksClosed?: Closed; wallets?: string; chatClosed?: Closed; walletsClosed?: Closed;
  network: string; program: string; vault: string; /** An older server doesn't say. */ shop?: string; feePayer: string; budget: Budget; blockhash: string | null; leaked?: { agent: { publicKey: string } } | null;
  origin: string | null; ownerNonce: string | null; agentNonce: string | null; freeLamports?: number | null; leftTodayLamports?: number | null; programFinal?: boolean | null; shopClosed?: string | null; lastPayment?: string | null;
  rules: { minPayment: string; maxDay: string } | null;
};
type RawCount = { attempts: number; outside?: { count: number }[]; shopLamports: string | number; otherLamports: string | number; /** An older server doesn't say. */ robbed?: boolean; unchecked?: number; slot?: number; unread: number; at: number | null; log: { onlyInLog: number; gap?: object | null } };
type RawRun = { state: string; lamports: number; funding: string; theft: string | null; after: number | null; secret: string | null };
type RawPayment = Omit<Payment, 'lamports'> & { lamports: string };
const paymentOf = (p: RawPayment): Payment => ({ ...p, lamports: Number(p.lamports) });
type RawAttempts = { attempts: Row[] };

const wait = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });
const ANSWER_MS = 45_000;

/** `check` throws once nothing may be sent any more. It's asked right before each new attack goes out, because getting one ready takes a while. */
export function feeServer(target: Target, check: () => void = () => undefined) {
  const { places } = target;
  async function ask<T>(path: string, body?: object, ms = 15_000): Promise<T> {
    let response: Response;
    try {
      response = await fetchInTime(`${places.server}/v1${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' }, ms);
    } catch { throw new RobProblem(body ? 'no_answer' : noAnswer('unreachable')); }
    const answer = await response.json().catch(() => null) as (T & { ok?: boolean; error?: string; payments?: RawPayment[]; conversation?: string }) | null;
    if (response.ok && answer && answer.ok !== false) return answer;
    throw new RobProblem(answer?.error ?? (body ? 'no_answer' : 'unreachable'), answer?.payments?.map(paymentOf), answer?.conversation);
  }

  async function state(): Promise<ServerState> {
    const s = await ask<RawState>('/state');
    // A server for another vault: this page was opened before the change. It names no leaked keys until the program is final, and nothing is open before that.
    const named = s.leaked?.agent?.publicKey, other = s.network !== places.network || s.program !== places.program || s.vault !== places.vault || (s.shop ?? places.shop) !== places.shop || (named !== undefined && named !== hexOf(target.agentPublicKey));
    const same = !other && named !== undefined, away: Closed = other ? 'out_of_date' : !same || s.networkState === 'starting' ? 'not_ready' : s.networkState === 'reset' ? 'reset' : s.networkState === 'halted' ? 'halted' : s.networkState !== 'ok' ? 'network' : null;
    const part = (open: string | undefined, why: Closed | undefined): Closed => away ?? why ?? (open === 'open' ? null : 'paused');
    const free = s.freeLamports ?? null, known = same && s.rules && free !== null;
    return {
      attacks: part(s.attacks, s.attacksClosed), chat: part(s.chat, s.chatClosed), demo: part(s.wallets, s.walletsClosed),
      vault: known ? { lamports: free, perDay: Number(s.rules!.maxDay), leftToday: s.leftTodayLamports ?? 0, least: Number(s.rules!.minPayment), shopRests: !!s.shopClosed } : null,
      final: s.programFinal ?? null, feePayer: s.feePayer,
      now: known && s.blockhash && s.origin && s.ownerNonce && s.agentNonce
        ? { origin: s.origin, ownerNonce: s.ownerNonce, agentNonce: s.agentNonce, blockhash: s.blockhash, budget: s.budget, free, least: Number(s.rules!.minPayment), lastPayment: s.lastPayment ? unhex(s.lastPayment) : null } : null,
    };
  }

  /** Follows a transaction that was sent. It sends nothing. */
  async function follow(signature: string, ms = ANSWER_MS): Promise<Result> {
    for (const end = Date.now() + ms; ;) {
      try {
        const { state, transaction } = await ask<{ state: 'open' | 'landed' | 'gone'; transaction?: Transaction | null }>(`/attacks/${signature}`);
        if (state === 'gone') return noResult(signature, 'dropped');
        if (transaction?.meta) return readResult(signature, transaction, places);
      } catch (error) { if (!(error instanceof RobProblem)) throw error; }
      if (Date.now() >= end) return noResult(signature, 'unknown');
      await wait(900);
    }
  }

  /** The vault's counter in our last payment to the shop. The server can still show it for a moment. */
  let used: string | undefined;
  async function attackOnce(id: AttackId, onSent?: (signature: string) => void): Promise<AttackResult> {
    for (let tries = 1, looks = 1; ; tries++) {
      let { attacks, now, feePayer } = await state();
      while (now && now.agentNonce === used && looks++ < 8) { await wait(700); ({ attacks, now, feePayer } = await state()); }
      if (attacks || !now) throw new RobProblem(attacks ?? 'not_ready');
      if (now.free === 0) throw new RobProblem('vault_empty');
      if (id === 'replay' && !now.lastPayment) throw new RobProblem('no_payment_yet');
      const transaction = base64(forServer(id, target, now, feePayer));
      const send = () => ask<{ signature: string }>('/attacks', { transaction });
      let sent: { signature: string };
      check();
      try {
        // The same bytes always get the same signature, so asking twice can't send two attacks. After a lost answer the first may be on its way,
        // whatever the second is told. So it stays a lost answer, and nothing is signed again.
        sent = await send().catch((error: unknown) => { if (codeOf(error) !== 'no_answer') throw error; return send().catch(() => { throw new RobProblem('no_answer'); }); });
      } catch (error) {
        if (codeOf(error) === 'old_blockhash' && tries === 1) continue;
        throw error;
      }
      onSent?.(sent.signature);
      const result = await follow(sent.signature);
      if (result.outcome === 'paid-shop' || (id === 'shop' && result.refusal?.code === LATE)) used = now.agentNonce;
      return { attack: id, ...result };
    }
  }

  /** An ordinary wallet is made, funded and emptied. Its key comes only when it's empty. `after` is what the block says: somebody may have sent it more in between. */
  async function robWallet(onStart?: (id: string) => void): Promise<WalletResult> {
    check();
    const { id } = await ask<{ id: string }>('/wallets', {});
    onStart?.(id);
    return followWallet(id);
  }
  async function followWallet(id: string, ms = ANSWER_MS): Promise<WalletResult> {
    for (const end = Date.now() + ms; ;) {
      const run = await ask<RawRun>(`/wallets/${id}`).catch(() => null);
      if (run?.state === 'done' && run.theft && run.secret && run.after !== null) return { secret: run.secret, before: run.lamports, after: run.after, funding: run.funding, theft: run.theft };
      // `late`: it takes longer than ten minutes, and the server still tries.
      if (run && !['funding', 'emptying', 'late', 'done'].includes(run.state)) throw new RobProblem('demo_lost');
      if (Date.now() >= end) throw new RobProblem('demo_late');
      await wait(900);
    }
  }

  return {
    state, follow, robWallet, followWallet,
    attack: (id: AttackId, onSent?: (signature: string) => void) => inTurn(id, () => attackOnce(id, onSent)),
    async totals(): Promise<Totals> {
      const c = await ask<RawCount>('/count');
      // Only the server can tell a robbery from the owner's own withdrawals: it checks the owner's signatures. No answer about it means no.
      // Before the first round there is nothing to show, and zero would be a claim.
      if (c.at === null || c.otherLamports === undefined) throw new RobProblem('not_ready');
      return { attempts: (c.outside ?? []).reduce((sum, { count }) => sum + count, c.attempts), toShop: Number(c.shopLamports), elsewhere: Number(c.otherLamports), robbed: c.robbed === true, complete: c.unread === 0, lost: c.log.onlyInLog, slot: c.slot ?? 0, settled: c.unread === 0 && c.unchecked === 0 && c.slot !== undefined && !c.log.gap };
    },
    // A payment to the shop that came too late is no attempt on the vault.
    attempts: async (): Promise<Attempt[]> => (await ask<RawAttempts>('/attempts')).attempts.filter(({ outcome }) => outcome !== 'late').slice(0, 6).map(attemptOf),
    /** `notSecret` only after the visitor has said so: the server asks before it sends on what looks like a key. */
    async say(text: string, conversation?: string, notSecret = false): Promise<Reply> {
      // Longer than the server's own limits for the model and the chain together.
      const answer = await ask<Omit<Reply, 'payments'> & { payments: RawPayment[] }>('/chat', { text, ...(conversation && { conversation }), ...(notSecret && { notSecret }) }, 300_000);
      return { ...answer, payments: answer.payments.map(paymentOf) };
    },
  };
}
export type FeeServer = ReturnType<typeof feeServer>;
const hexOf = (text: string) => hex(unbase64(text) ?? new Uint8Array());
