'use client';
import { useEffect, useRef, useState } from 'react';
import type { SignedDeliveryReceipt } from '@pq402xyz/sdk';
import { loadSdk, SETTLED_EVENT, type Settled } from '@/lib/live-payment';
import { payAndRun, type Stage } from '@/lib/paid-client';
import { formatSol, solanaSnapshot } from '@/lib/paid-endpoints';
import { receiptPath } from '@/lib/receipt-link';
import { Copy } from '../Code';
import css from './ProductCard.module.css';

/** One paid call, in the order it happens. A row covers the stages from its own to the next row's. */
const ROWS: { at: Stage; does: string; gets: string }[] = [
  { at: 'challenge', does: 'Ask for the data', gets: '402 Payment Required' },
  { at: 'sign', does: 'Fund a test wallet, then sign', gets: 'ML-DSA-44 signature' },
  { at: 'settle', does: 'Settle on Edgenet', gets: '200 OK + ML-DSA-65 receipt' },
  { at: 'decrypt', does: 'Check the receipt, open the answer', gets: 'ML-KEM-768 encrypted' },
];
type Run = { phase: 'idle' | 'running' | 'done' | 'failed'; starts: Partial<Record<Stage, number>>; end: number; error: string; receipt: SignedDeliveryReceipt | null };
const IDLE: Run = { phase: 'idle', starts: {}, end: 0, error: '', receipt: null };
const time = (ms: number) => (ms < 1000 ? `${Math.max(1, Math.round(ms))} ms` : `${(ms / 1000).toFixed(2)} s`);
const warm = () => { loadSdk().catch(() => {}); };

export function AgentTab({ active }: { active: boolean }) {
  const [run, setRun] = useState<Run>(IDLE);
  const busy = useRef(false);
  useEffect(() => { if (active) warm(); }, [active]);

  async function start() {
    if (busy.current) return;
    busy.current = true;
    setRun({ ...IDLE, phase: 'running' });
    try {
      const { transaction, receipt } = await payAndRun(solanaSnapshot, {}, true, (stage) => {
        const now = performance.now();
        setRun((r) => ({ ...r, starts: { ...r.starts, [stage]: now } }));
      });
      const end = performance.now();
      setRun((r) => ({ ...r, phase: 'done', end, receipt }));
      window.dispatchEvent(new CustomEvent<Settled>(SETTLED_EVENT, { detail: { transaction, receipt } }));
    } catch (caught) {
      const end = performance.now();
      const error = caught instanceof TypeError ? 'PQ402 could not be reached. Check your connection.' : caught instanceof Error ? caught.message : 'The call failed. Try again.';
      setRun((r) => ({ ...r, phase: 'failed', end, error }));
    } finally { busy.current = false; }
  }

  const { phase, starts, end, receipt } = run;
  const reached = ROWS.filter((row) => starts[row.at] !== undefined).length;
  return (
    <>
      <div className={css.bar}><span>Solana Edgenet · Test SOL</span><span>{formatSol(solanaSnapshot.lamports)} SOL a call</span></div>
      <div className={css.fill}>
        <p className={css.request}><b>POST</b> <span>{solanaSnapshot.path}</span></p>
        <ol className={css.trace}>
          {ROWS.map((row, i) => {
            const from = starts[row.at], next = ROWS[i + 1];
            const to = next && starts[next.at] !== undefined ? starts[next.at]! : end;
            const state = from === undefined ? 'idle' : i < reached - 1 || phase === 'done' ? 'done' : phase === 'failed' ? 'failed' : 'working';
            return (
              <li key={row.at} data-state={state}>
                <i aria-hidden /><span>{row.does}<b>{row.gets}</b></span>
                <time>{state === 'done' ? time(to - from!) : state === 'working' ? 'Running' : state === 'failed' ? 'Stopped' : ''}</time>
              </li>
            );
          })}
        </ol>
        <div className={css.outcome} role="status">
          {receipt ? (
            <>
              <p><b>{time(end - starts.challenge!)}</b> measured in this tab, wallet to answer</p>
              <p className={css.hash}><span>Receipt</span><code>{receipt.hash}</code><Copy text={receipt.hash} what="receipt hash" /></p>
            </>
          ) : <p className={css.quiet} data-error={run.error ? '' : undefined}>{run.error || (phase === 'running' ? 'Paying for a real call. This takes a few seconds.' : 'Makes a temporary wallet in this tab and pays for one real call. The answer comes back encrypted.')}</p>}
        </div>
        <div className={css.end}>
          <button type="button" className={css.button} aria-disabled={phase === 'running'} onClick={() => void start()} onPointerEnter={warm} onFocus={warm}>{phase === 'running' ? 'Running' : phase === 'idle' ? 'Run live' : 'Run again'}</button>
          <a href={receipt ? receiptPath(receipt) : '/directory'}>{receipt ? 'Verify the receipt' : 'See all paid APIs'}</a>
        </div>
      </div>
    </>
  );
}
