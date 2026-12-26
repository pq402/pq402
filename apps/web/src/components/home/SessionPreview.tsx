'use client';
import { useState } from 'react';
import { Check, Stop } from './icons';
import css from './Showcase.module.css';

/** Thousandths of a test SOL. A simulation: the real thing runs on /agent. */
const CAP = 5, PRICE = 1;
const sol = (value: number) => (value / 1000).toFixed(3);

export function SessionPreview() {
  const [calls, setCalls] = useState(2);
  const paid = Math.min(calls, CAP / PRICE);
  const blocked = calls > paid;
  const spent = paid * PRICE;
  return (
    <div className={css.window}>
      <dl className={css.rows}>
        <div><dt>Session cap</dt><dd>{sol(CAP)} test SOL</dd></div>
        <div><dt>Signed by the owner</dt><dd>ML-DSA-65</dd></div>
      </dl>
      <div className={css.meter} role="meter" aria-label="Spent in this simulation" aria-valuemin={0} aria-valuemax={CAP} aria-valuenow={spent} aria-valuetext={`${sol(spent)} of ${sol(CAP)} test SOL`} data-full={blocked || undefined}>
        {Array.from({ length: CAP / PRICE }, (_, i) => <i key={i} data-on={i < paid || undefined} />)}
      </div>
      <div className={css.spent}><b>{sol(spent)}</b><span>of {sol(CAP)} spent</span><span>{paid} calls</span></div>
      <p className={css.verdict} data-blocked={blocked || undefined} role="status">
        {blocked ? <><Stop /><span>Call {calls} blocked: over the cap</span><code>403</code></> : <><Check /><span>{paid ? `Voucher ${paid} accepted` : 'Session open'}</span>{paid > 0 && <code>200</code>}</>}
      </p>
      <div className={css.act}>
        <button type="button" className={`${css.button} ${css.live}`} onClick={() => setCalls(blocked ? 0 : calls + 1)}>{blocked ? 'Start again' : 'Simulate call'}</button>
        <span className={css.quiet}>~9 ms on the server, measured on pq402.com</span>
      </div>
    </div>
  );
}
