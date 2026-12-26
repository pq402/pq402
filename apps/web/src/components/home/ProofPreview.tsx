'use client';
import { useState } from 'react';
import { budget, MESSAGE_BYTES, SCALE } from '@/lib/budget';
import { RUBRIC, type Grade } from '@/lib/risk-grade';
import css from './Showcase.module.css';

const n = (value: number) => value.toLocaleString('en-US');
const { perSigner, total, left } = budget('mldsa', 'v2');
const parts = [
  { bytes: MESSAGE_BYTES, kind: 'message' }, { bytes: perSigner, kind: 'signer' }, { bytes: perSigner, kind: 'signer' }, { bytes: left, kind: 'free' },
];

export function ProofPreview() {
  const [grade, setGrade] = useState<Grade>('C');
  return (
    <div className={css.window}>
      <div className={css.exposure}>
        <span className={css.quiet}>Wallet exposure, A to F</span>
        <div role="group" aria-label="Show what a grade means" className={`${css.grades} ${css.live}`}>
          {RUBRIC.map((step) => <button key={step.grade} type="button" aria-pressed={grade === step.grade} onClick={() => setGrade(step.grade)}>{step.grade}</button>)}
        </div>
        <p role="status">{RUBRIC.find((step) => step.grade === grade)!.rule}</p>
      </div>
      <div className={css.frame}>
        <div className={css.frameHead}><span>TransactionV2 <code>0x82</code></span><span><b>{n(total)}</b> / {n(SCALE)} B</span></div>
        <svg viewBox={`0 0 ${SCALE} 400`} preserveAspectRatio="none" role="img" aria-label={`${n(MESSAGE_BYTES)} bytes of message, two ML-DSA-44 signatures of ${n(perSigner)} bytes each, and ${n(left)} bytes free`}>
          {parts.map(({ bytes, kind }, i) => <rect key={i} data-kind={kind} x={parts.slice(0, i).reduce((sum, p) => sum + p.bytes, 0)} width={bytes} height="400" />)}
        </svg>
        <dl className={css.facts}>
          <div><dt>ML-DSA-44</dt><dd>{n(perSigner)} B × 2</dd></div>
          <div><dt>Ed25519 signers</dt><dd>0</dd></div>
          <div><dt>Headroom</dt><dd>{n(left)} B</dd></div>
        </dl>
      </div>
    </div>
  );
}
