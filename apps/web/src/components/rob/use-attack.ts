import { useEffect, useRef, useState } from 'react';
import { overtaken } from '@/lib/rob-agent/in-turn';
import { keepLooking } from '@/lib/rob-agent/keep-looking';
import { codeOf, RobProblem } from '@/lib/rob-agent/problem';
import type { AttackId, AttackResult, Closed, Result } from '@/lib/rob-agent/types';
import type { visit } from '@/lib/rob-agent/visit';

/** `accepted`: the server or the node has taken the transaction. Before that nothing has been sent. */
export type Run = { state: 'ready' } | { state: 'sending'; attack: AttackId; accepted: boolean; slow: boolean } | { state: 'failed'; attack: AttackId; code: string } | { state: 'done'; result: AttackResult; /** The visitor paid the fee. */ own: boolean; /** No answer yet, and the page still asks for it. The visitor can go on. */ looking: boolean };
/** Who sends an attack: our server, or the visitor's own node with their own fee wallet. */
export type Sender = { attack(id: AttackId, onSent?: (signature: string) => void): Promise<AttackResult>; follow(signature: string, ms?: number): Promise<Result> };
type Parts = {
  sender: Sender; alone(work: () => Promise<void>): Promise<void>; memory: ReturnType<typeof visit>; paysOwn: boolean; /** Why our server can't be used, whoever pays. */ shut: Closed;
  /** Follows a transaction that was sent before a reload. */
  lookUp(signature: string, own: boolean, ms?: number): Promise<Result>;
  onAnswer(): void;
  /** The chain says that this attack has robbed the vault, in this block. */
  onRobbed(slot?: number): void;
};
const SLOW_MS = 6_000;
/** Problems that are over once the connection is back. One where something may have been sent isn't among them. */
export const PASSING = new Set(['offline', 'unreachable', 'network', 'node_unreachable', 'too_fast', 'halted']);

/** Calls back when what was closed is open again. */
export function useBack(away: Closed, back: () => void) {
  const was = useRef(away), call = useRef(back);
  useEffect(() => { call.current = back; });
  useEffect(() => { if (was.current && !away) call.current(); was.current = away; }, [away]);
}

/** One attack at a time, from the click to the chain's answer. `resumes` takes up the one that a reload interrupted; `mine` says which. */
export function useAttack({ sender, alone, memory, paysOwn, shut, lookUp, onAnswer, onRobbed }: Parts, mine: (id: AttackId) => boolean) {
  const [run, setRun] = useState<Run>({ state: 'ready' }), look = useRef(sender.follow);
  const work = (id: AttackId, own: boolean, send: (accepted: () => void) => Promise<AttackResult>) => alone(async () => {
    setRun({ state: 'sending', attack: id, accepted: false, slow: false });
    let slow: ReturnType<typeof setTimeout> | undefined;
    const wait = (accepted: boolean) => { clearTimeout(slow); slow = setTimeout(() => setRun((now) => (now.state === 'sending' ? { ...now, slow: true } : now)), SLOW_MS); setRun({ state: 'sending', attack: id, accepted, slow: false }); };
    wait(false);
    try {
      const result = await send(() => wait(true));
      finish(result, own);
    } catch (error) { fail(id, error); } finally { clearTimeout(slow); }
  });
  function fail(id: AttackId, error: unknown) { memory.settled(); setRun({ state: 'failed', attack: id, code: codeOf(error) }); }
  function finish(result: AttackResult, own: boolean) {
    if (overtaken(result)) return fail(result.attack, new RobProblem('shop_busy'));
    const looking = result.outcome === 'unknown';
    if (!looking) memory.settled();
    if (!looking && result.outcome !== 'dropped' && result.outcome !== 'empty') { memory.answered(result.attack); onAnswer(); }
    if (result.outcome === 'robbed') onRobbed(result.slot);
    if (result.outcome === 'paid-shop' && result.attack === 'shop' && !own) memory.paid(new Date().toISOString().slice(0, 10));
    setRun({ state: 'done', result, own, looking });
  }
  const attack = (id: AttackId) => {
    look.current = sender.follow;
    return work(id, paysOwn, (accepted) => sender.attack(id, (signature) => { memory.sent({ attack: id, signature, own: paysOwn }); accepted(); }));
  };
  const resume = useRef(() => {
    const { pending } = memory.read();
    if (!pending || !mine(pending.attack)) return;
    look.current = (signature, ms) => lookUp(signature, pending.own, ms);
    void work(pending.attack, pending.own, async (accepted) => { accepted(); return { attack: pending.attack, ...await look.current(pending.signature) }; });
  });
  useEffect(() => { resume.current(); }, []);
  // It holds nothing up: a new attack ends it, and the list of attempts still shows the old one.
  const finished = useRef(finish);
  useEffect(() => { finished.current = finish; });
  useEffect(() => {
    if (run.state !== 'done' || !run.looking) return;
    let wanted = true;
    const { result: { attack, signature }, own } = run;
    void keepLooking(async () => { const now = await look.current(signature, 0); return now.outcome === 'unknown' ? null : now; }, () => wanted).then((found) => {
      if (!wanted) return;
      if (found) finished.current({ attack, ...found }, own); else setRun({ ...run, looking: false });
    });
    return () => { wanted = false; };
  }, [run]);
  useBack(shut, () => setRun((now) => (now.state === 'failed' && PASSING.has(now.code) ? { state: 'ready' } : now)));
  return {
    run, attack,
    look: () => setRun((now) => (now.state === 'done' && now.result.outcome === 'unknown' ? { ...now, looking: true } : now)),
    clear: () => setRun({ state: 'ready' }),
  };
}
