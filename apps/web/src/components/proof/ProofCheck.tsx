'use client';
import page from '../page.module.css';
import { Mark } from '../tools/AgentTrace';
import css from './Proof.module.css';
import { useProofCheck, type ProofRun } from './use-proof-check';

export function outcome({ flip, checks, error }: ProofRun): string {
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
  const { run, working, start } = useProofCheck(file);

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
