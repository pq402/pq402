'use client';
import type { RefObject } from 'react';
import { ATTACKS, failedTitle, problem, sendingWords, verdict } from '@/content/rob-agent';
import { transactionLink } from '@/lib/rob-agent/link';
import type { AttackId, Cluster } from '@/lib/rob-agent/types';
import site from '../site/site.module.css';
import { KeepKey } from './KeepKey';
import type { Ending } from './key-scene';
import type { Run } from './use-attack';
import css from './Rob.module.css';

export const endingOf = (run: Run): Ending => {
  if (run.state === 'sending') return run.accepted ? 'trying' : 'ready';
  if (run.state !== 'done') return 'ready';
  const { outcome } = run.result;
  return outcome === 'refused' ? 'broken' : outcome === 'paid-shop' || outcome === 'robbed' ? 'opened' : outcome === 'unknown' ? 'trying' : 'ready';
};
export const attackOf = (run: Run) => (run.state === 'ready' ? undefined : run.state === 'done' ? run.result.attack : run.attack);
/** The word for an attack that has ended, or null while it hasn't. */
export const headline = (run: Run) => (run.state === 'failed' ? failedTitle(run.code) : run.state === 'done' && run.result.outcome !== 'unknown' ? verdict(run.result).title : null);
export const stageLabel = (run: Run) => ({ ready: 'A key in front of a lock', trying: 'A key turning in a lock', broken: 'A key broken off in a lock', opened: 'A key turned in a lock' })[endingOf(run)];

type Props = { run: Exclude<Run, { state: 'ready' }>; cluster: Cluster; look(): void; clear(): void; again(id: AttackId): void; /** What a failed attack offers. */ next: 'again' | 'pay' | null; payMyself(): void; /** The vault was robbed: this result stays, and nothing leads to another attack. */ over?: boolean; title: RefObject<HTMLHeadingElement | null>; foot: RefObject<HTMLDivElement | null> };
/** One attack on the first screen: what it does while the chain works, then one word, one sentence and the chain's own line. */
export function Verdict({ run, cluster, look, clear, again, next, payMyself, over = false, title, foot }: Props) {
  const words = run.state === 'sending' ? { title: sendingWords(run).title, text: run.slow ? sendingWords(run).text : ATTACKS[run.attack].how }
    : run.state === 'failed' ? { title: failedTitle(run.code), text: problem(run.code) } : verdict(run.result, run.looking);
  const result = run.state === 'done' ? run.result : null, own = run.state === 'done' && run.own, looking = run.state === 'done' && run.looking;
  const landed = result && ['refused', 'paid-shop', 'robbed'].includes(result.outcome), retry = over ? null : run.state === 'failed' ? (next ? run.attack : null) : result && !landed && result.outcome !== 'unknown' && result.outcome !== 'empty' ? result.attack : null;
  const pays = run.state === 'failed' && next === 'pay';
  return (
    <>
      <div role="status" className={css.verdict}>
        <h2 ref={title} className={css.word}>{words.title}</h2>
        <div className={css.foot} ref={foot}>
          <p className={css.why} data-alone={run.state === 'sending' || undefined}>{words.text}</p>
          {result?.refusal && <p className={css.raw}><span>The chain’s answer</span><code>{result.refusal.log ?? result.refusal.raw}</code></p>}
          {run.state !== 'sending' && (
            <div className={css.actions}>
              {landed && <KeepKey key={result.signature} attack={result.attack} result={result} cluster={cluster} own={own} />}
              {result?.outcome === 'unknown' && <button type="button" className={`${site.button} ${site.accent} ${css.plain}`} aria-disabled={looking} onClick={() => { if (!looking) look(); }}>{looking ? 'Looking' : 'Look again'}</button>}
              {!over && (landed || result?.outcome === 'unknown') && <a className={`${site.button} ${site.outline} ${css.plain}`} href="#ways">Try another way</a>}
              {retry && <button type="button" className={`${site.button} ${css.plain}`} onClick={() => (pays ? payMyself() : again(retry))}>{pays ? 'Pay the fee yourself' : 'Send a new one'}</button>}
              {result && <a className={css.link} href={transactionLink(result.signature, cluster)} target="_blank" rel="noopener">See the transaction<span className="sr-only"> (opens a new tab)</span></a>}
              {!landed && <button type="button" className={css.link} onClick={clear}>Back</button>}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
