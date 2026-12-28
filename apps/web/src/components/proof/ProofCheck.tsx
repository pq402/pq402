'use client';
import { useState } from 'react';
import type { ProofRecord } from '@/content/proof';
import { loadSdk } from '@/lib/live-payment';
import page from '../page.module.css';
import { Mark } from '../tools/AgentTrace';
import type { ProofCheck as Check } from './check-payment.mjs';
import css from './Proof.module.css';

type Run = { flip: boolean; checks?: Check[]; error?: string };

export function outcome({ flip, checks, error }: Run): string {
  if (error) return error;
  if (!checks) return 'Checking';
  const failed = checks.filter(({ ok }) => !ok).length;
  if (!failed) return flip ? 'Every check still passed with one byte changed. Don’t rely on this page.' : `All ${checks.length} checks passed in this browser.`;
  return flip
    ? `${failed} of ${checks.length} checks failed. One byte was changed, which makes the amount 0.001000001 SOL.`
    : `${failed} of ${checks.length} checks failed. This file doesn’t prove the payment.`;
}

/** `names` are the checks before the first run, so nothing moves when the results arrive. */
export function ProofCheck({ file, names }: { file: string; names: { id: string; name: string }[] }) {
  const [run, setRun] = useState<Run | null>(null);
  const working = run !== null && !run.checks && !run.error;

  async function start(flip: boolean) {
    if (working) return;
    setRun({ flip });
    try {
      const [sdk, { checkPayment, changeOneByte }, answer] = await Promise.all([loadSdk(), import('./check-payment.mjs'), fetch(file)]);
      if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
      const record = (await answer.json()) as ProofRecord;
      setRun({ flip, checks: checkPayment(flip ? changeOneByte(record, sdk) : record, sdk) });
    } catch { setRun({ flip, error: 'The payment file didn’t load. Check your connection and try again.' }); }
  }

  return (
    <div className={css.check}>
      <div className={page.actions}>
        <button type="button" className={page.button} aria-disabled={working} onClick={() => void start(false)}>Check the payment</button>
        <button type="button" className={page.button} data-quiet aria-disabled={working} onClick={() => void start(true)}>Change one byte</button>
      </div>
      <p className={css.outcome} role="status">{run ? outcome(run) : 'Runs in this browser with @pq402xyz/sdk.'}</p>
      <ul className={css.checks}>
        {names.map(({ id, name }) => {
          const done = run?.checks?.find((check) => check.id === id);
          const state = done ? (done.ok ? 'pass' : 'fail') : working ? 'working' : 'idle';
          return <li key={id} data-state={state}><Mark state={state} label={{ pass: 'Valid', fail: 'Not valid', working: 'Checking', idle: 'Not checked yet' }[state]} /><span>{name}</span></li>;
        })}
      </ul>
    </div>
  );
}
