'use client';
import { useState } from 'react';
import { RUBRIC, type Grade } from '@/lib/risk-grade';
import css from './Showcase.module.css';

/** The byte layout is in the hero, so this card is about the wallet alone. */
export function ProofPreview() {
  const [grade, setGrade] = useState<Grade>('C');
  const { from, rule } = RUBRIC.find((step) => step.grade === grade)!;
  return (
    <div className={css.window}>
      <span className={css.quiet}>Wallet exposure, A to F</span>
      <div role="group" aria-label="Show what a grade means" className={`${css.grades} ${css.live}`}>
        {RUBRIC.map((step) => <button key={step.grade} type="button" aria-pressed={grade === step.grade} onClick={() => setGrade(step.grade)}>{step.grade}</button>)}
      </div>
      <dl className={css.rows} role="status">
        <div><dt>Ed25519 key on Mainnet</dt><dd>{from === null ? 'Not yet' : 'Public'}</dd></div>
        <div><dt>SOL held</dt><dd>{from === null ? 'None on record' : rule.replace('Key public, ', '').replace(' to less than ', ' to ')}</dd></div>
        <div><dt>Needed from you</dt><dd>The address only</dd></div>
      </dl>
    </div>
  );
}
