'use client';
import { useEffect, useRef, type ReactNode } from 'react';
import { summarize, testSol, type Readback, type Reply } from '@/lib/agent-policy-client';
import { CHECKS, ENDPOINTS, formatSol, type CheckId, type Endpoint, type PolicyCheck } from '@/lib/agent-policy-rules';
import { encodeReceipt, VERIFY_PATH } from '@/lib/receipt-link';
import { Copy } from '../Code';
import css from './AgentTrace.module.css';

export type Run = {
  phase: 'idle' | 'asking' | 'paying' | 'settled' | 'blocked' | 'failed';
  endpoint: Endpoint; amount: number; askMs: number | null; before: string | null; checks: PolicyCheck[] | null; reply: Reply | null; back: Readback | null; error: string;
  /** What was sent, while its result isn't known. */ transaction: string | null;
};
export const IDLE_RUN: Run = { phase: 'idle', endpoint: 'edgenet/epoch', amount: 0, askMs: null, before: null, checks: null, reply: null, back: null, error: '', transaction: null };

export type State = 'idle' | 'working' | 'pass' | 'fail';
export const duration = (ms: number) => (ms < 1000 ? `${Math.max(1, Math.round(ms))} ms` : `${(ms / 1000).toFixed(2)} s`);
const WORDS = { idle: 'Not started', working: 'Working', pass: 'Passed', fail: 'Failed' };

/** Every row is laid out from the start, so nothing moves while a run fills it in. */
export function AgentTrace({ run, ready }: { run: Run; ready: boolean }) {
  const { phase, checks, reply, back } = run;
  const outcome = reply?.outcome;
  const asked = run.askMs !== null;
  const first: State = phase === 'idle' ? 'idle' : asked ? 'pass' : phase === 'failed' ? 'fail' : 'working';
  const refused = checks?.some((check) => check.outcome === 'fail');
  const second: State = phase === 'paying' ? 'working' : checks ? (refused ? 'fail' : 'pass') : phase === 'failed' && asked ? 'fail' : 'idle';
  const third: State = phase === 'paying' ? 'working' : phase === 'settled' ? 'pass' : phase === 'blocked' || (phase === 'failed' && checks) ? 'fail' : 'idle';

  const transaction = outcome?.transaction ?? run.transaction;
  const reading = outcome && !back ? 'Reading from the test network' : null;
  const before = run.before, after = back?.after ?? null;
  const balance = reading ?? (back && (before === null || after === null ? 'Couldn’t be read' : before === after ? `${testSol(after)}, unchanged` : `${formatSol(before)} → ${testSol(after)}`));
  const landed = outcome?.kind === 'settled' ? 'Confirmed' : reading ?? (back && (back.found === null ? 'Couldn’t be read' : back.found ? 'Found' : 'No transaction, as expected'));

  return (
    <div className={css.trace} data-phase={phase}>
      <div className={css.head}><h2 className="subtitle">Payment trace</h2><span>{phase === 'idle' ? 'Not started' : `${testSol(run.amount)} for ${ENDPOINTS[run.endpoint].label}`}</span></div>
      <ol className={css.steps}>
        <Step n={1} state={first} title="HTTP 402 Payment Required" time={asked ? duration(run.askMs!) : ''}>
          <p>{asked ? `The API charges ${testSol(run.amount)}` : 'The agent calls the API and gets the price'}</p>
        </Step>
        <Step n={2} state={second} title="Check the ML-DSA-65 spending limit" time={reply ? duration(reply.policyMs) : ''}>
          <ul className={css.checks}>
            {(Object.keys(CHECKS) as CheckId[]).map((id) => {
              const result = checks?.find((check) => check.id === id)?.outcome ?? 'not_run';
              return <li key={id} data-outcome={result}><Mark state={result === 'not_run' ? 'idle' : result} label={{ pass: 'Passed', fail: 'Failed', not_run: 'Not checked' }[result]} />{CHECKS[id]}</li>;
            })}
          </ul>
        </Step>
        <Step n={3} state={third} title={phase === 'settled' ? 'Payment settled' : phase === 'blocked' ? 'Payment refused' : 'Settle the payment'} time={phase === 'settled' && reply ? duration(reply.settleMs) : ''}>
          <div className={css.verdict} role={phase === 'failed' ? 'alert' : 'status'} data-phase={phase}>
            <strong>{{ idle: 'No result yet', asking: 'Asking for the price', paying: 'Checking, then settling', settled: 'Settled on the test network', blocked: 'Refused by the spending limit', failed: 'Stopped' }[phase]}</strong>
            <span>{phase === 'failed' ? run.error : outcome?.kind === 'blocked' ? outcome.message : outcome?.kind === 'settled' ? `Paid ${testSol(run.amount)}. ${summarize(outcome.data)}.` : phase === 'idle' ? (ready ? 'The budget is signed. Choose a payment to run.' : 'Sign the budget, then choose a payment to run.') : 'Waiting for PQ402.'}</span>
          </div>
        </Step>
      </ol>
      <dl className={css.rows}>
        <Row label="Transaction ID" extra={transaction && <Copy text={transaction} what="transaction ID" />}>{transaction && <span className={css.hash}>{transaction.match(/.{8}/g)!.map((part, i) => <span key={i}>{part}</span>)}</span>}</Row>
        <Row label="Signatures">{outcome && (outcome.kind === 'settled' ? 'Agent and fee payer, both ML-DSA-44' : outcome.feePayerSigned ? 'Agent and fee payer' : 'Agent only. PQ402 didn’t co-sign, so the transaction can’t settle.')}</Row>
        <Row label="On the test network">{landed}</Row>
        <Row label="Agent’s balance">{balance}</Row>
        <Row label="ML-DSA-65 receipt">{outcome && (outcome.kind === 'settled' ? <>{outcome.receiptValid ? 'Signature valid' : 'Not valid for this payment'}. <a href={`${VERIFY_PATH}#receipt=${encodeReceipt(outcome.receipt)}`} target="_blank" rel="noopener">Verify the receipt<span className="sr-only"> (opens a new tab)</span></a></> : 'No receipt, because nothing was paid')}</Row>
      </dl>
    </div>
  );
}

export function Step({ n, state, title, time, children }: { n: number; state: State; title: string; time: string; children: ReactNode }) {
  return (
    <li className={css.step} data-state={state}>
      <Mark state={state} label={WORDS[state]} />
      <div><h3><b>{n}</b>{title}</h3>{children}</div>
      <span className={css.time}>{state === 'working' ? <Elapsed /> : time}</span>
    </li>
  );
}
export const Row = ({ label, children, extra }: { label: string; children: ReactNode; extra?: ReactNode }) => <div><dt>{label}</dt><dd>{children || <i />}</dd>{extra && <dd>{extra}</dd>}</div>;

/** Real elapsed time since this step began. Writes to one text node, without rendering. */
function Elapsed() {
  const el = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const from = performance.now();
    let frame = 0;
    const tick = () => { if (el.current) el.current.textContent = duration(performance.now() - from); frame = requestAnimationFrame(tick); };
    tick();
    return () => cancelAnimationFrame(frame);
  }, []);
  return <span ref={el} aria-hidden />;
}

/** Hollow, turning, ticked or crossed: each state has its own shape. */
export const Mark = ({ state, label }: { state: State; label: string }) => (
  <svg viewBox="0 0 16 16" className={css.mark} data-state={state} role="img" aria-label={label}>
    <rect x=".5" y=".5" width="15" height="15" />
    {state === 'working' && <rect className={css.turn} x="5" y="5" width="6" height="6" />}
    {state === 'pass' && <path d="M4 8.4 6.9 11.2 12 5.2" />}
    {state === 'fail' && <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" />}
  </svg>
);
